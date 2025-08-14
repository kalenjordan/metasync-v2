import chalk from 'chalk';
import inquirer from 'inquirer';
import { readConfig, writeConfig, getConfigPath } from '../config.js';

export function addShopCommands(program) {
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
    .command('defaults')
    .description('Set default source and target shops')
    .option('-s, --source <name>', 'Set default source shop')
    .option('-t, --target <name>', 'Set default target shop')
    .action(async (options) => {
      try {
        const config = await readConfig();
        
        if (!config.shops || config.shops.length === 0) {
          console.log(chalk.yellow('No shops configured yet.'));
          return;
        }

        const currentDefaultSource = config.shops.find(s => s.defaultSource);
        const currentDefaultTarget = config.shops.find(s => s.defaultTarget);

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

  program
    .command('shops')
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
}