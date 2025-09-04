import chalk from 'chalk';

export class ProgressTracker {
  constructor(resourceType, operation = 'Processing') {
    this.resourceType = resourceType;
    this.operation = operation;
    this.startTime = Date.now();
    this.lastUpdate = 0;
  }

  showInitial(verbose = false) {
    if (!verbose) {
      process.stdout.write(chalk.cyan(`  ${this.operation} ${this.resourceType}...`) + ` 0 total`);
    }
  }

  update(current, total = null, verbose = false) {
    if (!verbose) {
      // Throttle updates to every 100ms to reduce flickering
      const now = Date.now();
      if (now - this.lastUpdate < 100) return;
      this.lastUpdate = now;

      const totalText = total ? ` (${current}/${total})` : ` ${current} total`;
      process.stdout.write(chalk.cyan(`\r  ${this.operation} ${this.resourceType}...`) + totalText);
    }
  }

  clear(verbose = false) {
    if (!verbose) {
      OutputFormatter.clearLine();
    }
  }

  complete(counts, options = {}) {
    const { fresh = false, latestTimestamp = null, formatSyncMessage = null } = options;
    const { total = 0, created = 0, updated = 0, errors = 0, skipped = 0 } = counts;
    
    // Clear the progress line first
    this.clear(options.verbose);
    
    // Format the completion message based on operation type
    let message;
    if (this.operation === 'Ingesting') {
      message = `✓ Ingested ${total} ${this.resourceType} (${created} created, ${updated} updated)`;
      if (formatSyncMessage && latestTimestamp) {
        message = formatSyncMessage(message, latestTimestamp, fresh);
      }
    } else if (this.operation === 'Applying') {
      const appliedTotal = created + updated;
      message = `✓ Applied ${appliedTotal} ${this.resourceType} (${created} created, ${updated} updated)`;
    } else {
      // Generic completion message
      const parts = [];
      if (created > 0) parts.push(`${created} created`);
      if (updated > 0) parts.push(`${updated} updated`);
      if (skipped > 0) parts.push(`${skipped} skipped`);
      message = `✓ ${this.operation} ${total} ${this.resourceType}`;
      if (parts.length > 0) {
        message += ` (${parts.join(', ')})`;
      }
    }
    
    OutputFormatter.success(message, '  ');
    
    if (errors > 0) {
      OutputFormatter.error(`Errors: ${errors}`, '    ');
    }
    
    // Show elapsed time for operations that took more than 2 seconds (verbose only)
    const elapsed = Date.now() - this.startTime;
    if (elapsed > 2000 && options.verbose) {
      const seconds = Math.round(elapsed / 1000);
      OutputFormatter.gray(`Completed in ${seconds}s`, '    ');
    }
  }
}

export class OutputFormatter {
  static phaseHeader(phase, description) {
    console.log(chalk.bold(`\n${phase}: ${description}\n`));
  }
  
  static operationHeader(operation) {
    console.log(chalk.cyan(operation));
  }
  
  static subOperation(text, indent = '  ') {
    console.log(`${indent}${text}`);
  }
  
  static result(text, indent = '    ') {
    console.log(`${indent}${text}`);
  }
  
  static success(text, indent = '') {
    console.log(chalk.green(`${indent}${text}`));
  }
  
  static warning(text, indent = '') {
    console.log(chalk.yellow(`${indent}${text}`));
  }
  
  static error(text, indent = '') {
    console.log(chalk.red(`${indent}${text}`));
  }
  
  static gray(text, indent = '') {
    console.log(chalk.gray(`${indent}${text}`));
  }
  
  static progress(current, total, text) {
    const percentage = Math.round((current / total) * 100);
    process.stdout.write(`\r  ${text}: ${current}/${total} (${percentage}%)`);
  }
  
  static clearLine() {
    // Get terminal width, default to 120 if not available
    const width = process.stdout.columns || 120;
    process.stdout.write('\r' + ' '.repeat(width) + '\r');
  }
  
  static completionMessage(resource, counts) {
    const messages = [];
    if (counts.created > 0) messages.push(`${counts.created} created`);
    if (counts.updated > 0) messages.push(`${counts.updated} updated`);
    if (counts.skipped > 0) messages.push(`${counts.skipped} skipped`);
    if (counts.errors > 0) messages.push(chalk.red(`${counts.errors} errors`));
    
    const message = messages.length > 0 
      ? `${resource}: ${messages.join(', ')}`
      : `${resource}: No changes`;
    
    console.log(`  ${message}`);
  }
  
  static batchProgress(current, total, operation) {
    const percentage = Math.round((current / total) * 100);
    process.stdout.write(`\r  ${chalk.cyan(operation)}: ${current}/${total} (${percentage}%)`);
  }
}