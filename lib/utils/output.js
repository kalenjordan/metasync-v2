import chalk from 'chalk';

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