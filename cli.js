#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import { readConfig } from './lib/config.js';
import { getStoreColor } from './lib/cli/utils.js';
import { addDbCommands } from './lib/cli/db-commands.js';
import { createShopCommand } from './lib/cli/shop-command.js';
import { createSyncCommand, createIngestCommand, createApplyCommand } from './lib/cli/sync-commands.js';
import { addStatusCommands } from './lib/cli/status-commands.js';
import { addDebugCommands } from './lib/cli/debug-commands.js';
import { addDeleteCommands } from './lib/cli/delete-commands.js';
import { createCleanupCommand } from './lib/cli/cleanup-commands.js';
import { addRunsCommand } from './lib/cli/runs-command.js';
import { registerTestCommands } from './lib/cli/test-commands.js';
import { registerLocationCommands } from './lib/cli/location-commands.js';
import { registerMetaobjectCommands } from './lib/cli/metaobject-commands.js';
import { registerMetafieldCommands } from './lib/cli/metafield-commands.js';
import { registerProductCommands } from './lib/cli/product-commands.js';
import { addGraphQLCommand } from './lib/cli/graphql-command.js';
import { addCursorCommands } from './lib/cli/cursor-commands.js';
import { registerFileCommands } from './lib/cli/file-command.js';
import { createMonitorCommand } from './lib/cli/monitor-command.js';
import { registerMenuCommands } from './lib/cli/menu-commands.js';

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
    
    if (defaultSource && defaultTarget) {
      const sourceColor = chalk.hex(getStoreColor(defaultSource.name));
      const targetColor = chalk.hex(getStoreColor(defaultTarget.name));
      return `Defaults: ${sourceColor(defaultSource.name)} → ${targetColor(defaultTarget.name)}`;
    } else if (defaultSource) {
      const sourceColor = chalk.hex(getStoreColor(defaultSource.name));
      return `Default source: ${sourceColor(defaultSource.name)}`;
    } else if (defaultTarget) {
      const targetColor = chalk.hex(getStoreColor(defaultTarget.name));
      return `Default target: ${targetColor(defaultTarget.name)}`;
    }
    
    return '';
  } catch (error) {
    return '';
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
      
      // Map of commands to their subcommands
      const subcommandMap = {
        'shop': ['list', 'add', 'defaults', 'protect', 'unprotect', 'scopes'],
        'db': ['info', 'reset', 'open'],
        'product': ['view'],
        'metaobject': ['list', 'view', 'definitions'],
        'metafield': ['definitions'],
        'location': ['list'],
        'file': ['list'],
        'menu': ['list', 'view'],
        'test': ['endtoend', 'reset', 'cleanup'],
        'cursor': ['list', 'get', 'set', 'clear', 'clear-all'],
        'cleanup': ['products', 'collections', 'files', 'metaobjects', 'pages', 'menus', 'all']
      };
      
      function formatItem(term, description, subcommands) {
        if (subcommands && subcommands.length > 0) {
          // Put subcommands inline with description
          const subcommandsText = chalk.cyan(`[${subcommands.join(', ')}]`);
          const fullDescription = `${subcommandsText} ${description}`;
          if (description) {
            const fullText = `${term.padEnd(termWidth + itemSeparatorWidth)}${fullDescription}`;
            return helper.wrap(fullText, helpWidth - itemIndentWidth, termWidth + itemSeparatorWidth);
          }
          return `${term.padEnd(termWidth + itemSeparatorWidth)}${subcommandsText}`;
        }
        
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
        const subcommands = subcommandMap[cmd.name()] || [];
        return {
          name: cmd.name(),
          description: cmd.description(),
          item: formatItem(helper.subcommandTerm(cmd), cmd.description(), subcommands)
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
          '🔄 Core Sync': ['sync', 'ingest', 'apply'],
          '📊 Status & Inspection': ['status', 'runs', 'cursor'],
          '🏪 Configuration': ['shop'],
          '📦 Entities': ['product', 'metaobject', 'metafield', 'location', 'file'],
          '💾 Database': ['db'],
          '🔬 Development': ['test', 'graphql'],
          '⚠️  Dangerous': ['cleanup', 'delete']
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
program.addCommand(createShopCommand());
program.addCommand(createSyncCommand());
program.addCommand(createIngestCommand());
program.addCommand(createApplyCommand());
program.addCommand(createCleanupCommand());
addStatusCommands(program);
addDbCommands(program);
addDebugCommands(program);
addDeleteCommands(program);
addRunsCommand(program);
registerTestCommands(program);
registerProductCommands(program);
registerLocationCommands(program);
registerMetaobjectCommands(program);
registerMetafieldCommands(program);
addGraphQLCommand(program);
addCursorCommands(program);

// Add files command
registerFileCommands(program);

// Add menu commands
registerMenuCommands(program);

// Add monitor command
program.addCommand(createMonitorCommand());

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