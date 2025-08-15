#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import { readConfig } from './lib/config.js';
import { addDbCommands } from './lib/cli/db-commands.js';
import { addShopCommands } from './lib/cli/shop-commands.js';
import { addSyncCommands } from './lib/cli/sync-commands.js';
import { addStatusCommands } from './lib/cli/status-commands.js';
import { addDebugCommands } from './lib/cli/debug-commands.js';
import { addDeleteCommands } from './lib/cli/delete-commands.js';
import { addRunsCommand } from './lib/cli/runs-command.js';
import { createCalibrateBatchCommand, createCleanupCalibrationCommand } from './lib/cli/calibrate-batch-size.js';
import { addTestCommand } from './lib/cli/test-command.js';
import { registerLocationsCommands } from './lib/cli/locations-commands.js';
import { registerMetaobjectsCommands } from './lib/cli/metaobjects-commands.js';
import { registerMetafieldsCommands } from './lib/cli/metafields-commands.js';
import { addGraphQLCommand } from './lib/cli/graphql-command.js';
import { addCursorCommands } from './lib/cli/cursor-commands.js';
import { filesCommand } from './lib/cli/files-command.js';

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

// Load and display defaults
async function getDefaultsDescription() {
  try {
    const config = await readConfig();
    const defaultSource = config.shops?.find(s => s.defaultSource);
    const defaultTarget = config.shops?.find(s => s.defaultTarget);
    
    let description = 'CLI tool for syncing Shopify store data';
    
    if (defaultSource || defaultTarget) {
      description += '\n\n' + chalk.bold('Current Defaults:');
      if (defaultSource) {
        description += '\n  Source: ' + chalk.green(defaultSource.name);
      }
      if (defaultTarget) {
        description += '\n  Target: ' + chalk.blue(defaultTarget.name);
      }
    }
    
    return description;
  } catch (error) {
    return 'CLI tool for syncing Shopify store data';
  }
}

// Set up program with dynamic description
const description = await getDefaultsDescription();

program
  .name('metasync')
  .description(description)
  .version('1.0.0')
  .showSuggestionAfterError(true)
  .configureHelp({
    sortSubcommands: false,
    subcommandTerm: (cmd) => cmd.name(),
    formatHelp: (cmd, helper) => {
      const termWidth = helper.padWidth(cmd, helper);
      const helpWidth = helper.helpWidth || 80;
      const itemIndentWidth = 2;
      const itemSeparatorWidth = 2;
      
      function formatItem(term, description) {
        if (description) {
          const fullText = `${term.padEnd(termWidth + itemSeparatorWidth)}${description}`;
          return helper.wrap(fullText, helpWidth - itemIndentWidth, termWidth + itemSeparatorWidth);
        }
        return term;
      }
      
      function formatList(textArray) {
        return textArray.join('\n').replace(/^/gm, ' '.repeat(itemIndentWidth));
      }
      
      let output = [];
      
      const commandDetails = helper.visibleCommands(cmd).map(cmd => {
        return {
          name: cmd.name(),
          description: cmd.description(),
          item: formatItem(helper.subcommandTerm(cmd), cmd.description())
        };
      });
      
      if (helper.commandUsage(cmd)) {
        output.push(helper.commandUsage(cmd));
      }
      
      if (helper.commandDescription(cmd)) {
        output.push(helper.commandDescription(cmd));
      }
      
      if (helper.visibleArguments(cmd).length) {
        output.push('', 'Arguments:', formatList(helper.visibleArguments(cmd).map((argument) => {
          return formatItem(helper.argumentTerm(argument), argument.description);
        })));
      }
      
      if (helper.visibleOptions(cmd).length) {
        output.push('', 'Options:', formatList(helper.visibleOptions(cmd).map((option) => {
          return formatItem(helper.optionTerm(option), helper.optionDescription(option));
        })));
      }
      
      if (commandDetails.length) {
        output.push('', 'Commands:');
        
        const groups = {
          '🔄 Sync Pipeline': ['sync', 'ingest', 'apply'],
          '🏪 Shop Management': ['shops', 'add-shop', 'defaults'],
          '🔍 Data Inspection': ['status', 'lookup', 'lookup-metaobject', 'runs'],
          '📦 Entity Management': ['locations', 'metafields', 'metaobjects'],
          '💾 Database': ['db'],
          '🛠️ Utilities': ['graphql', 'calibrate-batch', 'cleanup-calibration', 'map'],
          '🧹 Cleanup & Testing': ['cleanup', 'delete', 'test:endtoend']
        };
        
        for (const [groupName, groupCommands] of Object.entries(groups)) {
          const groupItems = commandDetails.filter(cmd => groupCommands.includes(cmd.name));
          if (groupItems.length > 0) {
            output.push('', `  ${chalk.bold(groupName)}:`);
            output.push(formatList(groupItems.map(cmd => cmd.item)));
          }
        }
      }
      
      return output.join('\n') + '\n';
    }
  });

// Add command modules
addShopCommands(program);
addSyncCommands(program);
addStatusCommands(program);
addDbCommands(program);
addDebugCommands(program);
addDeleteCommands(program);
addRunsCommand(program);
addTestCommand(program);
registerLocationsCommands(program);
registerMetaobjectsCommands(program);
registerMetafieldsCommands(program);
addGraphQLCommand(program);
addCursorCommands(program);

// Add files command
program
  .command('files')
  .description('List recent files from source and target shops')
  .option('-s, --source <shop>', 'Source shop name')
  .option('-t, --target <shop>', 'Target shop name')
  .option('-l, --limit <number>', 'Number of files to fetch (default: 25)', parseInt)
  .action(filesCommand);

// Add calibrate commands
program.addCommand(createCalibrateBatchCommand());
program.addCommand(createCleanupCalibrationCommand());

// Main async wrapper for proper error handling
async function main() {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    console.error(chalk.red('\nCommand failed:'), error.message);
    console.error(chalk.gray('\nStack trace:'));
    console.error(error.stack);
    process.exit(1);
  }
}

// Run the CLI
main();