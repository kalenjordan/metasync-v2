/**
 * Safe terminal output utilities that work in all environments
 */

export function clearLine() {
  if (process.stdout.clearLine && typeof process.stdout.clearLine === 'function') {
    process.stdout.clearLine(0);
  } else {
    // Fallback: print a newline if clearLine isn't available
    process.stdout.write('\n');
  }
}

export function cursorTo(position = 0) {
  if (process.stdout.cursorTo && typeof process.stdout.cursorTo === 'function') {
    process.stdout.cursorTo(position);
  }
  // No fallback needed for cursorTo
}

export function updateProgress(message) {
  clearLine();
  cursorTo(0);
  process.stdout.write(message);
}