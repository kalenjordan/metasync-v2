import { OutputFormatter, ProgressTracker } from '../utils/output.js';
import { handleError } from '../utils/error-handler.js';
import { withThrottleHandling } from '../utils/throttle-handler.js';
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
    OutputFormatter.clearLine();
    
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
  
  getCursor(verbose = false) {
    const cursorRecord = this.db.getCursor(this.cursorKey);
    if (cursorRecord?.last_end_cursor && verbose) {
      OutputFormatter.gray(`  Resuming from cursor: ${cursorRecord.last_end_cursor}`);
    }
    return cursorRecord?.last_end_cursor || null;
  }
  
  saveCursor(cursor) {
    this.db.setCursor(this.cursorKey, null, cursor);
  }
  
  clearCursor() {
    this.db.clearCursor(this.cursorKey);
  }
  
  async executeMutation(mutation, variables, options = {}) {
    const { verbose = false, operationName = 'operation' } = options;
    
    try {
      const response = await withThrottleHandling(
        () => this.targetClient.request(mutation, { variables }),
        { 
          verbose, 
          maxRetries: 5, 
          initialDelay: 1000 
        }
      );
      return { success: true, data: response };
    } catch (error) {
      // Add variables to error details for better debugging
      error.details = {
        ...error.details,
        variables: variables,
        mutation: mutation ? mutation.split('\n')[0].trim() : 'No mutation provided'
      };
      // Always handle the error and exit - don't continue after mutation failures
      handleError(error, operationName || options.operation, options.resource, true);
      return { success: false, error }; // This won't be reached but kept for safety
    }
  }
  
  async executeMutationWithoutExit(mutation, variables, options = {}) {
    const { verbose = false, operationName = 'operation' } = options;
    
    try {
      const response = await withThrottleHandling(
        () => this.targetClient.request(mutation, { variables }),
        { 
          verbose, 
          maxRetries: 5, 
          initialDelay: 1000 
        }
      );
      return { success: true, data: response };
    } catch (error) {
      // Return the error without exiting, for retry logic
      return { success: false, error };
    }
  }
  
  async processBatch(items, batchSize, processFunc, options = {}) {
    const { verbose = false } = options;
    const counts = { created: 0, updated: 0, errors: 0 };
    const total = items.length;
    
    for (let i = 0; i < total; i += batchSize) {
      const batch = items.slice(i, Math.min(i + batchSize, total));
      const batchResults = await processFunc(batch);
      
      counts.created += batchResults.created || 0;
      counts.updated += batchResults.updated || 0;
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

  // Progress tracking methods - delegate to ProgressTracker
  createProgressTracker() {
    return new ProgressTracker(this.resourceType, 'Applying');
  }

  showInitialProgress(verbose = false) {
    // Deprecated - use ProgressTracker directly
    const tracker = this.createProgressTracker();
    tracker.showInitial(verbose);
  }

  updateProgress(current, total, verbose = false) {
    // Deprecated - use ProgressTracker directly
    const tracker = this.createProgressTracker();
    tracker.update(current, total, verbose);
  }

  clearProgress(verbose = false) {
    // Deprecated - use ProgressTracker directly
    if (!verbose) {
      OutputFormatter.clearLine();
    }
  }

  showCompletionMessage(counts) {
    // Deprecated - use ProgressTracker directly
    const tracker = this.createProgressTracker();
    tracker.complete(counts);
  }

  async delay(ms = 1000) {
    await new Promise(resolve => setTimeout(resolve, ms));
  }
}