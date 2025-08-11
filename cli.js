#!/usr/bin/env node

import { Command } from 'commander';
import { addDbCommands } from './lib/cli/db-commands.js';
import { addShopCommands } from './lib/cli/shop-commands.js';
import { addSyncCommands } from './lib/cli/sync-commands.js';
import { addStatusCommands } from './lib/cli/status-commands.js';
import { addDebugCommands } from './lib/cli/debug-commands.js';
import { addDeleteCommands } from './lib/cli/delete-commands.js';
import { createCalibrateBatchCommand } from './lib/cli/calibrate-batch-size.js';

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

// Add calibrate command
program.addCommand(createCalibrateBatchCommand());

program
  .addHelpCommand('help [command]', 'Show help for a command')
  .parse(process.argv);