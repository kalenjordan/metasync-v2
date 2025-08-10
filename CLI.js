#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import inquirer from 'inquirer';
import ora from 'ora';
import { readConfig, writeConfig, getConfigPath } from './lib/config.js';
import { syncProducts } from './lib/sync.js';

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

program
  .command('add-shop')
  .description('Add a new shop to the configuration')
  .option('-n, --name <name>', 'Shop name/identifier')
  .option('-d, --domain <domain>', 'Shop domain (e.g., store.myshopify.com)')
  .option('-t, --token <token>', 'Access token')
  .option('-p, --protected', 'Mark shop as protected', false)
  .action(async (options) => {
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'name',
        message: 'Shop name/identifier:',
        when: !options.name,
        validate: (input) => input.length > 0 || 'Shop name is required'
      },
      {
        type: 'input',
        name: 'domain',
        message: 'Shop domain (e.g., store.myshopify.com):',
        when: !options.domain,
        validate: (input) => input.includes('.myshopify.com') || 'Invalid domain format'
      },
      {
        type: 'password',
        name: 'token',
        message: 'Access token:',
        when: !options.token,
        mask: '*',
        validate: (input) => input.startsWith('shpat_') || 'Token should start with shpat_'
      },
      {
        type: 'confirm',
        name: 'protected',
        message: 'Mark as protected?',
        default: false,
        when: options.protected === undefined
      }
    ]);

    const shopData = {
      name: options.name || answers.name,
      domain: options.domain || answers.domain,
      accessToken: options.token || answers.token,
      protected: options.protected || answers.protected
    };

    try {
      const config = await readConfig();
      
      if (!config.shops) {
        config.shops = [];
      }

      const existingIndex = config.shops.findIndex(s => s.name === shopData.name);
      if (existingIndex >= 0) {
        const { overwrite } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'overwrite',
            message: `Shop "${shopData.name}" already exists. Overwrite?`,
            default: false
          }
        ]);

        if (!overwrite) {
          console.log(chalk.yellow('Operation cancelled'));
          return;
        }
        config.shops[existingIndex] = shopData;
      } else {
        config.shops.push(shopData);
      }

      await writeConfig(config);
      console.log(chalk.green(`✓ Shop "${shopData.name}" added successfully to ${getConfigPath()}`));
    } catch (error) {
      console.error(chalk.red('Error adding shop:'), error.message);
      process.exit(1);
    }
  });

program
  .command('list')
  .description('List all configured shops')
  .action(async () => {
    try {
      const config = await readConfig();
      
      if (!config.shops || config.shops.length === 0) {
        console.log(chalk.yellow('No shops configured yet.'));
        console.log(chalk.gray('Use "metasync add-shop" to add your first shop.'));
        return;
      }

      console.log(chalk.bold('\nConfigured Shops:\n'));
      config.shops.forEach((shop, index) => {
        console.log(chalk.cyan(`${index + 1}. ${shop.name}`));
        console.log(`   Domain: ${shop.domain}`);
        console.log(`   Token: ${chalk.gray('***' + shop.accessToken.slice(-4))}`);
        
        const flags = [];
        if (shop.protected !== false) {
          flags.push(chalk.yellow('Protected'));
        }
        if (shop.defaultSource) {
          flags.push(chalk.green('Default Source'));
        }
        if (shop.defaultTarget) {
          flags.push(chalk.blue('Default Target'));
        }
        
        if (flags.length > 0) {
          console.log(`   ${flags.join(' | ')}`);
        }
        console.log();
      });
    } catch (error) {
      console.error(chalk.red('Error listing shops:'), error.message);
      process.exit(1);
    }
  });

program
  .command('sync')
  .description('Sync products between shops')
  .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
  .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
  .option('-l, --limit <number>', 'Limit number of products to sync', parseInt)
  .option('-v, --verbose', 'Show detailed output', false)
  .action(async (options) => {
    const spinner = ora('Loading configuration...').start();
    
    try {
      const config = await readConfig();
      
      if (!config.shops || config.shops.length === 0) {
        spinner.fail('No shops configured');
        console.log(chalk.gray('Use "metasync add-shop" to configure shops first.'));
        process.exit(1);
      }

      // Find source shop - use default if not specified
      let sourceShop;
      if (options.source) {
        sourceShop = config.shops.find(s => s.name === options.source);
        if (!sourceShop) {
          spinner.fail(`Source shop "${options.source}" not found`);
          process.exit(1);
        }
      } else {
        sourceShop = config.shops.find(s => s.defaultSource);
        if (!sourceShop) {
          spinner.fail('No source shop specified and no default source configured');
          console.log(chalk.gray('Use -s to specify a source shop or set defaultSource: true in config'));
          process.exit(1);
        }
      }

      // Find target shop - use default if not specified
      let targetShop;
      if (options.target) {
        targetShop = config.shops.find(s => s.name === options.target);
        if (!targetShop) {
          spinner.fail(`Target shop "${options.target}" not found`);
          process.exit(1);
        }
      } else {
        targetShop = config.shops.find(s => s.defaultTarget);
        if (!targetShop) {
          spinner.fail('No target shop specified and no default target configured');
          console.log(chalk.gray('Use -t to specify a target shop or set defaultTarget: true in config'));
          process.exit(1);
        }
      }

      // Check if target shop is protected (default is true if not explicitly set to false)
      if (targetShop.protected !== false) {
        spinner.fail(`Cannot sync to protected shop "${targetShop.name}"`);
        console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
        process.exit(1);
      }

      spinner.text = 'Starting sync...';
      
      const result = await syncProducts(sourceShop, targetShop, {
        limit: options.limit,
        verbose: options.verbose,
        spinner
      });

      spinner.succeed(`Sync completed: ${sourceShop.name} → ${targetShop.name}`);

      console.log('\n' + chalk.bold('Sync Summary:'));
      console.log(`  Products fetched: ${result.fetched}`);
      console.log(`  Products created: ${chalk.green(result.created)}`);
      console.log(`  Products updated: ${chalk.blue(result.updated)}`);
      console.log(`  Products skipped: ${chalk.yellow(result.skipped)}`);
      if (result.errors > 0) {
        console.log(`  Errors: ${chalk.red(result.errors)}`);
      }
    } catch (error) {
      spinner.fail('Sync failed');
      console.error(chalk.red('Error:'), error.message);
      if (options.verbose) {
        console.error(error);
      }
      process.exit(1);
    }
  });

program
  .addHelpCommand('help [command]', 'Show help for a command')
  .parse(process.argv);