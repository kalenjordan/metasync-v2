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
}