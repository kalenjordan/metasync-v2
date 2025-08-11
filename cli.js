#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import inquirer from 'inquirer';
import { readConfig, writeConfig, getConfigPath } from './lib/config.js';
import { SyncDatabase } from './lib/database.js';
import { DataIngestion } from './lib/ingestion.js';
import { createShopifyClient } from './lib/shopify.js';
import { GET_PRODUCTS } from './lib/graphql/productQueries.js';
import { addDbCommands } from './lib/cli/db-commands.js';
import { getShops } from './lib/cli/utils.js';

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
  .description('Sync data between Shopify stores (resumable)')
  .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
  .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
  .option('-l, --limit <number>', 'Limit number of items to sync', parseInt)
  .option('-v, --verbose', 'Show detailed output', false)
  .action(async (options) => {
    try {
      const { sourceShop, targetShop } = await getShops(options);

      // Check if target shop is protected (default is true if not explicitly set to false)
      if (targetShop.protected !== false) {
        console.error(chalk.red(`Cannot sync to protected shop "${targetShop.name}"`));
        console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
        process.exit(1);
      }
      
      console.log(chalk.bold(`\nSyncing: ${sourceShop.name} → ${targetShop.name}\n`));
      
      // Initialize database
      const database = new SyncDatabase(sourceShop.name, targetShop.name);
      
      // Start or resume a run
      const run = database.getCurrentRun() || database.startRun();
      
      if (run.status === 'in_progress') {
        console.log(chalk.yellow('Resuming previous sync run...'));
        console.log(chalk.gray(`  Run ID: #${run.id}`));
        console.log(chalk.gray(`  Phase: ${run.phase}`));
      } else {
        console.log(chalk.cyan('Starting new sync run...'));
        console.log(chalk.gray(`  Run ID: #${run.id}`));
      }
      
      // Phase 1: Ingest data from source
      if (run.phase === 'ingestion' || !run.phase) {
        database.updateRunPhase(run.id, 'ingestion');
        
        const sourceClient = createShopifyClient(sourceShop);
        const ingestion = new DataIngestion(sourceClient, database);
        
        console.log(chalk.bold('\nPhase 1: Ingestion (Source → Database)'));
        
        const counts = await ingestion.bulkIngest(options.verbose, options.limit);
        
        console.log(chalk.green('\n✓ Ingestion complete'));
        console.log(`  Metafield definitions: ${counts.metafieldDefinitions}`);
        console.log(`  Metaobject definitions: ${counts.metaobjectDefinitions}`);
        console.log(`  Metaobjects: ${counts.metaobjects}`);
        console.log(`  Collections: ${counts.collections}`);
        console.log(`  Products: ${counts.products}`);
        
        // Update phase to apply
        database.updateRunPhase(run.id, 'apply');
      }
      
      // Phase 2: Apply to target (Collections → Products)
      if (run.phase === 'apply') {
        console.log(chalk.bold('\nPhase 2: Apply (Database → Target)'));
        
        const targetClient = createShopifyClient(targetShop);
        
        // Import apply modules
        const { CollectionsApply } = await import('./lib/apply/collections.js');
        const { ProductsApply } = await import('./lib/apply/products.js');
        
        // Apply collections first
        const collectionsApply = new CollectionsApply(database, targetClient);
        const collectionsResult = await collectionsApply.apply(options.verbose);
        
        // Then apply products
        const productsApply = new ProductsApply(database, targetClient);
        const productsResult = await productsApply.apply(options.verbose);
        
        console.log(chalk.green('\n✓ Apply phase complete'));
        console.log(`  Collections: ${collectionsResult.created} created, ${collectionsResult.updated} updated`);
        console.log(`  Products: ${productsResult.created} created, ${productsResult.updated} updated`);
        if (collectionsResult.errors > 0 || productsResult.errors > 0) {
          console.log(chalk.red(`  Errors: ${collectionsResult.errors + productsResult.errors}`));
        }
      }
      
      // Mark run as complete
      database.completeRun(run.id);
      console.log(chalk.green('\n✓ Sync run complete'));
      
      database.close();
      
    } catch (error) {
      console.error(chalk.red('Sync failed:'), error.message);
      if (options.verbose) {
        console.error(error);
      }
      process.exit(1);
    }
  });

program
  .command('ingest')
  .description('Ingest data from source shop to database (ingestion phase only)')
  .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
  .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
  .option('-l, --limit <number>', 'Limit number of items to ingest', parseInt)
  .option('-v, --verbose', 'Show detailed output', false)
  .action(async (options) => {
    try {
      const { sourceShop, targetShop } = await getShops(options);
      
      console.log(chalk.bold(`\nIngesting: ${sourceShop.name} → ${targetShop.name} (database)\n`));
      
      // Initialize database
      const database = new SyncDatabase(sourceShop.name, targetShop.name);
      
      // Start or resume a run
      const run = database.getCurrentRun() || database.startRun('ingestion');
      
      if (run.status === 'in_progress' && run.phase === 'ingestion') {
        console.log(chalk.yellow('Resuming previous ingestion...'));
        console.log(chalk.gray(`  Run ID: #${run.id}`));
      } else if (run.phase === 'apply') {
        console.log(chalk.yellow('Previous run was in apply phase. Starting new ingestion run...'));
        database.completeRun(run.id);
        const newRun = database.startRun('ingestion');
        console.log(chalk.gray(`  Run ID: #${newRun.id}`));
      } else {
        console.log(chalk.cyan('Starting new ingestion...'));
        console.log(chalk.gray(`  Run ID: #${run.id}`));
      }
      
      const sourceClient = createShopifyClient(sourceShop);
      const ingestion = new DataIngestion(sourceClient, database);
      
      console.log(chalk.bold('\nPhase: Ingestion (Source → Database)'));
      
      const counts = await ingestion.bulkIngest(options.verbose, options.limit);
      
      console.log(chalk.green('\n✓ Ingestion complete'));
      console.log(`  Metafield definitions: ${counts.metafieldDefinitions}`);
      console.log(`  Metaobject definitions: ${counts.metaobjectDefinitions}`);
      console.log(`  Metaobjects: ${counts.metaobjects}`);
      console.log(`  Collections: ${counts.collections}`);
      console.log(`  Products: ${counts.products}`);
      
      // Leave the run in ingestion phase for potential apply later
      console.log(chalk.gray('\nRun "metasync apply" to apply this data to the target shop'));
      
      database.close();
      
    } catch (error) {
      console.error(chalk.red('Ingestion failed:'), error.message);
      if (options.verbose) {
        console.error(error);
      }
      process.exit(1);
    }
  });

program
  .command('apply')
  .description('Apply data from database to target shop (for testing)')
  .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
  .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
  .option('-v, --verbose', 'Show detailed output', false)
  .action(async (options) => {
    try {
      const { sourceShop, targetShop } = await getShops(options);

      // Check if target shop is protected
      if (targetShop.protected !== false) {
        console.error(chalk.red(`Cannot apply to protected shop "${targetShop.name}"`));
        console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
        process.exit(1);
      }
      
      console.log(chalk.bold(`\nApplying: ${sourceShop.name} → ${targetShop.name}\n`));
      
      // Initialize database
      const database = new SyncDatabase(sourceShop.name, targetShop.name);
      
      // Check if there's data to apply
      const metaobjectsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_metaobjects').get().count;
      const collectionsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_collections').get().count;
      const productsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_products').get().count;
      
      if (metaobjectsCount === 0 && collectionsCount === 0 && productsCount === 0) {
        console.log(chalk.yellow('No data in database to apply.'));
        console.log(chalk.gray('Run "metasync sync" first to ingest data from source.'));
        database.close();
        return;
      }
      
      console.log(chalk.cyan('Data available to apply:'));
      console.log(`  Metaobjects: ${metaobjectsCount}`);
      console.log(`  Collections: ${collectionsCount}`);
      console.log(`  Products: ${productsCount}`);
      
      console.log(chalk.bold('\nPhase: Apply (Database → Target)'));
      console.log(chalk.yellow('  Note: Apply phase not yet fully implemented'));
      console.log(chalk.gray('  This will eventually sync collections and products to the target shop'));
      
      // Implement apply phase
      const targetClient = createShopifyClient(targetShop);
      
      // Import apply modules
      const { DefinitionsApply } = await import('./lib/apply/definitions.js');
      const { CollectionsApply } = await import('./lib/apply/collections.js');
      const { ProductsApply } = await import('./lib/apply/products.js');
      
      // Apply definitions first - they define the schema
      console.log(chalk.bold('\nApplying definitions...'));
      const definitionsApply = new DefinitionsApply(database, targetClient);
      const definitionsResult = await definitionsApply.apply(options.verbose);
      
      // Apply collections
      const collectionsApply = new CollectionsApply(database, targetClient);
      const collectionsResult = await collectionsApply.apply(options.verbose);
      
      // Then apply products
      const productsApply = new ProductsApply(database, targetClient);
      const productsResult = await productsApply.apply(options.verbose);
      
      console.log(chalk.green('\n✓ Apply phase complete'));
      console.log(`  Metafield definitions: ${definitionsResult.metafieldDefinitions.created} created, ${definitionsResult.metafieldDefinitions.skipped} skipped`);
      console.log(`  Metaobject definitions: ${definitionsResult.metaobjectDefinitions.created} created, ${definitionsResult.metaobjectDefinitions.skipped} skipped`);
      console.log(`  Collections: ${collectionsResult.created} created, ${collectionsResult.updated} updated`);
      console.log(`  Products: ${productsResult.created} created, ${productsResult.updated} updated`);
      const totalErrors = (definitionsResult.metafieldDefinitions.errors || 0) + 
                         (definitionsResult.metaobjectDefinitions.errors || 0) +
                         (collectionsResult.errors || 0) + 
                         (productsResult.errors || 0);
      if (totalErrors > 0) {
        console.log(chalk.red(`  Errors: ${totalErrors}`));
      }
      
      database.close();
      
    } catch (error) {
      console.error(chalk.red('Apply failed:'), error.message);
      if (options.verbose) {
        console.error(error);
      }
      process.exit(1);
    }
  });

program
  .command('status')
  .description('Show sync status for a shop')
  .option('-s, --shop <shop>', 'Shop name to check (uses default target if not specified)')
  .option('-l, --limit <number>', 'Number of recent products to show', parseInt, 5)
  .action(async (options) => {
    try {
      const config = await readConfig();
      
      if (!config.shops || config.shops.length === 0) {
        console.error(chalk.red('No shops configured'));
        process.exit(1);
      }

      // Find the shop to check
      let shop;
      if (options.shop) {
        shop = config.shops.find(s => s.name === options.shop);
        if (!shop) {
          console.error(chalk.red(`Shop "${options.shop}" not found`));
          process.exit(1);
        }
      } else {
        shop = config.shops.find(s => s.defaultTarget);
        if (!shop) {
          console.error(chalk.red('No shop specified and no default target configured'));
          console.log(chalk.gray('Use -s to specify a shop or set defaultTarget: true in config'));
          process.exit(1);
        }
      }

      console.log(chalk.bold(`\nSync Status for ${shop.name}\n`));
      
      const client = createShopifyClient(shop);
      
      // Query for products with metasync tag
      const query = `
        query GetMetasyncProducts($first: Int!, $query: String!) {
          productsCount(query: $query) {
            count
          }
          products(first: $first, query: $query, sortKey: UPDATED_AT, reverse: true) {
            edges {
              node {
                id
                title
                handle
                updatedAt
                createdAt
                tags
              }
            }
          }
        }
      `;
      
      const response = await client.request(query, {
        variables: {
          first: options.limit,
          query: 'tag:metasync'
        }
      });
      
      const count = response.data.productsCount.count;
      const products = response.data.products.edges.map(e => e.node);
      
      console.log(chalk.cyan(`Total synced products: ${count}`));
      
      if (products.length > 0) {
        console.log(chalk.cyan(`\nMost recently updated (showing ${products.length}):\n`));
        
        products.forEach((product, index) => {
          const updatedDate = new Date(product.updatedAt);
          const createdDate = new Date(product.createdAt);
          const isNew = Math.abs(updatedDate - createdDate) < 60000; // Within 1 minute
          
          console.log(`${index + 1}. ${product.title}`);
          console.log(`   Handle: ${chalk.gray(product.handle)}`);
          console.log(`   Updated: ${chalk.gray(updatedDate.toLocaleString())}`);
          if (isNew) {
            console.log(`   ${chalk.green('(newly created)')}`);
          }
          console.log();
        });
      } else {
        console.log(chalk.gray('\nNo products synced yet.'));
      }
    } catch (error) {
      console.error(chalk.red('Error:'), error.message);
      process.exit(1);
    }
  });

addDbCommands(program);

program
  .addHelpCommand('help [command]', 'Show help for a command')
  .parse(process.argv);