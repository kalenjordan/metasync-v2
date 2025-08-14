import { OutputFormatter } from '../utils/output.js';
import { handleError } from '../utils/error-handler.js';
import chalk from 'chalk';

export class ApplyBase {
  constructor(database, targetClient, resourceType) {
    this.db = database;
    this.targetClient = targetClient;
    this.resourceType = resourceType;
    this.cursorKey = `${resourceType}_apply`;
  }
  
  /**
   * Standard apply pattern - shows "Applying..." then clears and shows results
   * @param {Function} applyFunc - The actual apply logic that returns counts
   * @param {Object} options - Options including verbose flag
   */
  async standardApply(applyFunc, options = {}) {
    const { verbose = false } = options;
    
    // Show "Applying..." message (no newline so it can be cleared)
    process.stdout.write(chalk.cyan(`  Applying ${this.resourceType}...`));
    
    // Run the actual apply logic
    const results = await applyFunc();
    
    // Clear the "Applying..." line and show results
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    
    // Show the results
    const created = results.created || 0;
    const updated = results.updated || 0;
    const skipped = results.skipped || 0;
    const errors = results.errors || 0;
    
    const total = created + updated;
    
    // Always show the breakdown for consistency
    let message = `  ✓ Applied ${total} ${this.resourceType}`;
    const parts = [];
    parts.push(`${created} created`);
    parts.push(`${updated} updated`);
    if (skipped > 0) parts.push(`${skipped} skipped`);
    message += ` (${parts.join(', ')})`;
    
    console.log(chalk.green(message));
    
    if (errors > 0) {
      console.log(chalk.red(`  Errors: ${errors}`));
    }
    
    return results;
  }
  
  getCursor() {
    const cursor = this.db.getCursor(this.cursorKey);
    if (cursor) {
      OutputFormatter.gray(`  Resuming from cursor: ${cursor}`);
    }
    return cursor;
  }
  
  saveCursor(cursor) {
    this.db.saveCursor(this.cursorKey, cursor);
  }
  
  clearCursor() {
    this.db.clearCursor(this.cursorKey);
  }
  
  async executeMutation(mutation, variables, options = {}) {
    const { verbose = false, operationName = 'operation' } = options;
    
    try {
      const response = await this.targetClient.request(mutation, variables);
      return { success: true, data: response };
    } catch (error) {
      if (verbose) {
        handleError(error, {
          operation: operationName,
          variables,
          context: this.resourceType
        });
      }
      return { success: false, error };
    }
  }
  
  async processBatch(items, batchSize, processFunc, options = {}) {
    const { verbose = false } = options;
    const counts = { created: 0, updated: 0, skipped: 0, errors: 0 };
    const total = items.length;
    
    for (let i = 0; i < total; i += batchSize) {
      const batch = items.slice(i, Math.min(i + batchSize, total));
      const batchResults = await processFunc(batch);
      
      counts.created += batchResults.created || 0;
      counts.updated += batchResults.updated || 0;
      counts.skipped += batchResults.skipped || 0;
      counts.errors += batchResults.errors || 0;
      
      if (!verbose) {
        OutputFormatter.batchProgress(
          Math.min(i + batchSize, total), 
          total, 
          `Applying ${this.resourceType}`
        );
      }
      
      this.saveCursor(items[Math.min(i + batchSize, total) - 1].id);
    }
    
    if (!verbose) {
      OutputFormatter.clearLine();
    }
    
    return counts;
  }
  
  handleUserErrors(userErrors, context = '') {
    if (userErrors && userErrors.length > 0) {
      const errorMessages = userErrors.map(e => `${e.field}: ${e.message}`).join(', ');
      OutputFormatter.error(`  User errors${context ? ` for ${context}` : ''}: ${errorMessages}`);
      return true;
    }
    return false;
  }

  showInitialProgress(verbose = false) {
    if (!verbose) {
      process.stdout.write(`  Applying ${this.resourceType}...`);
    }
  }

  updateProgress(current, total, verbose = false) {
    if (!verbose) {
      process.stdout.write(`\r  Applying ${this.resourceType}... (${current}/${total})`);
    }
  }

  clearProgress(verbose = false) {
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
  }

  showCompletionMessage(counts) {
    const { created = 0, updated = 0, skipped = 0, errors = 0 } = counts;
    const total = created + updated;
    
    // Always show in the standard format: "Applied X resources (Y created, Z updated/skipped)"
    if (skipped > 0 && updated === 0) {
      OutputFormatter.success(`✓ Applied ${total} ${this.resourceType} (${created} created, ${skipped} skipped)`, '  ');
    } else if (skipped > 0) {
      OutputFormatter.success(`✓ Applied ${total} ${this.resourceType} (${created} created, ${updated} updated, ${skipped} skipped)`, '  ');
    } else {
      OutputFormatter.success(`✓ Applied ${total} ${this.resourceType} (${created} created, ${updated} updated)`, '  ');
    }
    
    if (errors > 0) {
      OutputFormatter.error(`Errors: ${errors}`, '    ');
    }
  }

  async delay(ms = 1000) {
    await new Promise(resolve => setTimeout(resolve, ms));
  }
}