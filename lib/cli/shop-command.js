import { Command } from 'commander';
import chalk from 'chalk';
import inquirer from 'inquirer';
import { readConfig, writeConfig, getConfigPath } from '../config.js';
import { displayScopes } from '../utils/scopes.js';

export function createShopCommand() {
  const shopCommand = new Command('shop')
    .description('Manage shop configuration')
    .showSuggestionAfterError(true);

  // Shop list subcommand
  shopCommand
    .command('list')
    .description('List all configured shops')
    .action(async () => {
      try {
        const config = await readConfig();
        
        if (!config.shops || config.shops.length === 0) {
          console.log(chalk.yellow('No shops configured yet.'));
          console.log(chalk.gray('Use "metasync shop add" to add your first shop.'));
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

  // Shop add subcommand
  shopCommand
    .command('add')
    .description('Add a new shop to the configuration')
    .option('-n, --name <name>', 'Shop name/identifier')
    .option('-d, --domain <domain>', 'Shop domain (e.g., store.myshopify.com)')
    .option('-t, --token <token>', 'Access token')
    .option('-p, --protected', 'Mark shop as protected', false)
    .action(async (options) => {
      // Import the scopes function
      const { getCommaSeparatedScopes } = await import('../utils/scopes.js');

      // Display required scopes before prompting
      console.log(chalk.cyan('\nRequired API scopes:'));
      console.log(chalk.gray(getCommaSeparatedScopes()));
      console.log();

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

  // Shop defaults subcommand
  shopCommand
    .command('defaults')
    .description('Set default source and target shops')
    .option('-s, --source <name>', 'Set default source shop')
    .option('-t, --target <name>', 'Set default target shop')
    .option('--reset', 'Reset defaults to demo-source and demo-target')
    .action(async (options) => {
      try {
        const config = await readConfig();
        
        if (!config.shops || config.shops.length === 0) {
          console.log(chalk.yellow('No shops configured yet.'));
          return;
        }

        const currentDefaultSource = config.shops.find(s => s.defaultSource);
        const currentDefaultTarget = config.shops.find(s => s.defaultTarget);

        // Handle reset flag
        if (options.reset) {
          const demoSource = config.shops.find(s => s.name === 'demo-source');
          const demoTarget = config.shops.find(s => s.name === 'demo-target');
          
          if (!demoSource || !demoTarget) {
            console.error(chalk.red('Error: Cannot reset - demo-source and/or demo-target shops not found'));
            console.log(chalk.gray('Available shops: ' + config.shops.map(s => s.name).join(', ')));
            process.exit(1);
          }
          
          // Clear all existing defaults
          config.shops.forEach(s => {
            delete s.defaultSource;
            delete s.defaultTarget;
          });
          
          // Set demo shops as defaults
          demoSource.defaultSource = true;
          demoTarget.defaultTarget = true;
          
          await writeConfig(config);
          console.log(chalk.green('✓ Defaults reset to demo-source and demo-target'));
          return;
        }

        // If flags are provided, set defaults directly
        if (options.source || options.target) {
          let updated = false;

          if (options.source) {
            const sourceShop = config.shops.find(s => s.name === options.source);
            if (!sourceShop) {
              console.error(chalk.red(`Error: Shop "${options.source}" not found`));
              console.log(chalk.gray('Available shops: ' + config.shops.map(s => s.name).join(', ')));
              process.exit(1);
            }
            
            // Clear any existing default source
            config.shops.forEach(s => delete s.defaultSource);
            
            // Set new default source
            sourceShop.defaultSource = true;
            console.log(chalk.green(`✓ Default source set to "${options.source}"`));
            updated = true;
          }

          if (options.target) {
            const targetShop = config.shops.find(s => s.name === options.target);
            if (!targetShop) {
              console.error(chalk.red(`Error: Shop "${options.target}" not found`));
              console.log(chalk.gray('Available shops: ' + config.shops.map(s => s.name).join(', ')));
              process.exit(1);
            }
            
            // Clear any existing default target
            config.shops.forEach(s => delete s.defaultTarget);
            
            // Set new default target
            targetShop.defaultTarget = true;
            console.log(chalk.green(`✓ Default target set to "${options.target}"`));
            updated = true;
          }

          if (updated) {
            await writeConfig(config);
          }
          return;
        }

        // Interactive mode - original behavior
        // Ask what to configure
        const { action } = await inquirer.prompt([
          {
            type: 'list',
            name: 'action',
            message: 'What would you like to configure?',
            choices: [
              { name: 'Set default source' + (currentDefaultSource ? chalk.gray(` (current: ${currentDefaultSource.name})`) : ''), value: 'source' },
              { name: 'Set default target' + (currentDefaultTarget ? chalk.gray(` (current: ${currentDefaultTarget.name})`) : ''), value: 'target' },
              { name: 'Set both defaults', value: 'both' }
            ]
          }
        ]);

        if (action === 'source' || action === 'both') {
          const sourceChoices = config.shops.map(shop => ({
            name: shop.name + (shop.defaultSource ? chalk.green(' (current default)') : ''),
            value: shop.name
          }));

          const { sourceShop } = await inquirer.prompt([
            {
              type: 'list',
              name: 'sourceShop',
              message: 'Select default source shop:',
              choices: sourceChoices,
              default: currentDefaultSource?.name
            }
          ]);

          // Clear any existing default source
          config.shops.forEach(s => delete s.defaultSource);
          
          // Set new default source
          const selectedSource = config.shops.find(s => s.name === sourceShop);
          selectedSource.defaultSource = true;
          
          console.log(chalk.green(`✓ Default source set to "${sourceShop}"`));
        }

        if (action === 'target' || action === 'both') {
          const targetChoices = config.shops.map(shop => ({
            name: shop.name + (shop.defaultTarget ? chalk.blue(' (current default)') : ''),
            value: shop.name
          }));

          const { targetShop } = await inquirer.prompt([
            {
              type: 'list',
              name: 'targetShop',
              message: 'Select default target shop:',
              choices: targetChoices,
              default: currentDefaultTarget?.name
            }
          ]);

          // Clear any existing default target
          config.shops.forEach(s => delete s.defaultTarget);
          
          // Set new default target
          const selectedTarget = config.shops.find(s => s.name === targetShop);
          selectedTarget.defaultTarget = true;
          
          console.log(chalk.green(`✓ Default target set to "${targetShop}"`));
        }

        await writeConfig(config);
      } catch (error) {
        console.error(chalk.red('Error setting defaults:'), error.message);
        process.exit(1);
      }
    });

  // Shop protect subcommand
  shopCommand
    .command('protect')
    .description('Mark a shop as protected to prevent accidental modifications')
    .argument('[name]', 'Shop name to protect')
    .action(async (name) => {
      try {
        const config = await readConfig();
        
        if (!config.shops || config.shops.length === 0) {
          console.log(chalk.yellow('No shops configured yet.'));
          return;
        }

        let shopToProtect;
        
        if (name) {
          // Find shop by name
          shopToProtect = config.shops.find(s => s.name === name);
          if (!shopToProtect) {
            console.error(chalk.red(`Error: Shop "${name}" not found`));
            console.log(chalk.gray('Available shops: ' + config.shops.map(s => s.name).join(', ')));
            process.exit(1);
          }
        } else {
          // Interactive mode - show list of unprotected shops
          const unprotectedShops = config.shops.filter(s => s.protected === false);
          
          if (unprotectedShops.length === 0) {
            console.log(chalk.yellow('All shops are already protected.'));
            return;
          }

          const { selectedShop } = await inquirer.prompt([
            {
              type: 'list',
              name: 'selectedShop',
              message: 'Select shop to protect:',
              choices: unprotectedShops.map(shop => ({
                name: `${shop.name} (${shop.domain})`,
                value: shop.name
              }))
            }
          ]);

          shopToProtect = config.shops.find(s => s.name === selectedShop);
        }

        if (shopToProtect.protected !== false) {
          console.log(chalk.yellow(`Shop "${shopToProtect.name}" is already protected.`));
          return;
        }

        // Confirm protection
        const { confirm } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'confirm',
            message: chalk.cyan(`Are you sure you want to protect "${shopToProtect.name}"? This will prevent it from being used as a target for sync operations.`),
            default: true
          }
        ]);

        if (!confirm) {
          console.log(chalk.yellow('Operation cancelled'));
          return;
        }

        // Protect the shop
        shopToProtect.protected = true;
        await writeConfig(config);
        
        console.log(chalk.green(`✓ Shop "${shopToProtect.name}" has been protected`));
        console.log(chalk.gray('This shop is now protected from being used as a target for sync operations.'));
      } catch (error) {
        console.error(chalk.red('Error protecting shop:'), error.message);
        process.exit(1);
      }
    });

  // Shop unprotect subcommand
  shopCommand
    .command('unprotect')
    .description('Remove protected status from a shop')
    .argument('[name]', 'Shop name to unprotect')
    .action(async (name) => {
      try {
        const config = await readConfig();
        
        if (!config.shops || config.shops.length === 0) {
          console.log(chalk.yellow('No shops configured yet.'));
          return;
        }

        let shopToUnprotect;
        
        if (name) {
          // Find shop by name
          shopToUnprotect = config.shops.find(s => s.name === name);
          if (!shopToUnprotect) {
            console.error(chalk.red(`Error: Shop "${name}" not found`));
            console.log(chalk.gray('Available shops: ' + config.shops.map(s => s.name).join(', ')));
            process.exit(1);
          }
        } else {
          // Interactive mode - show list of protected shops
          const protectedShops = config.shops.filter(s => s.protected !== false);
          
          if (protectedShops.length === 0) {
            console.log(chalk.yellow('No protected shops found.'));
            return;
          }

          const { selectedShop } = await inquirer.prompt([
            {
              type: 'list',
              name: 'selectedShop',
              message: 'Select shop to unprotect:',
              choices: protectedShops.map(shop => ({
                name: `${shop.name} (${shop.domain})`,
                value: shop.name
              }))
            }
          ]);

          shopToUnprotect = config.shops.find(s => s.name === selectedShop);
        }

        if (shopToUnprotect.protected === false) {
          console.log(chalk.yellow(`Shop "${shopToUnprotect.name}" is not protected.`));
          return;
        }

        // Confirm unprotection
        const { confirm } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'confirm',
            message: chalk.yellow(`⚠️  Are you sure you want to unprotect "${shopToUnprotect.name}"? This will allow sync operations to modify this shop.`),
            default: false
          }
        ]);

        if (!confirm) {
          console.log(chalk.yellow('Operation cancelled'));
          return;
        }

        // Unprotect the shop
        shopToUnprotect.protected = false;
        await writeConfig(config);

        console.log(chalk.green(`✓ Shop "${shopToUnprotect.name}" has been unprotected`));
        console.log(chalk.gray('This shop can now be used as a target for sync operations.'));
      } catch (error) {
        console.error(chalk.red('Error unprotecting shop:'), error.message);
        process.exit(1);
      }
    });

  // Shop scopes subcommand
  shopCommand
    .command('scopes')
    .description('List required API scopes for Metasync shops')
    .action(() => {
      displayScopes();
    });

  return shopCommand;
}