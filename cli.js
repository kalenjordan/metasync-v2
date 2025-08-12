#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import { addDbCommands } from './lib/cli/db-commands.js';
import { addShopCommands } from './lib/cli/shop-commands.js';
import { addSyncCommands } from './lib/cli/sync-commands.js';
import { addStatusCommands } from './lib/cli/status-commands.js';
import { addDebugCommands } from './lib/cli/debug-commands.js';
import { addDeleteCommands } from './lib/cli/delete-commands.js';
import { addRunsCommand } from './lib/cli/runs-command.js';
import { createCalibrateBatchCommand, createCleanupCalibrationCommand } from './lib/cli/calibrate-batch-size.js';

// Global error handler
process.on('uncaughtException', (error) => {
  console.error(chalk.red('\nUnexpected error occurred:'), error.message);
  console.error(chalk.gray('\nStack trace:'));
  console.error(error.stack);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error(chalk.red('\nUnhandled promise rejection:'), reason);
  if (reason instanceof Error) {
    console.error(chalk.gray('\nStack trace:'));
    console.error(reason.stack);
  }
  process.exit(1);
});

const program = new Command();

program
  .name('metasync')
  .description('CLI tool for syncing Shopify store data')
  .version('1.0.0')
  .showSuggestionAfterError(true)
  .configureHelp({
    sortSubcommands: true,
    subcommandTerm: (cmd) => cmd.name()
  });

// Add command modules
addShopCommands(program);
addSyncCommands(program);
addStatusCommands(program);
addDbCommands(program);
addDebugCommands(program);
addDeleteCommands(program);
addRunsCommand(program);

// Add calibrate commands
program.addCommand(createCalibrateBatchCommand());
program.addCommand(createCleanupCalibrationCommand());

// Parse with error handling
try {
  program
    .addHelpCommand('help [command]', 'Show help for a command')
    .parse(process.argv);
} catch (error) {
  console.error(chalk.red('\nCommand failed:'), error.message);
  console.error(chalk.gray('\nStack trace:'));
  console.error(error.stack);
  process.exit(1);
}