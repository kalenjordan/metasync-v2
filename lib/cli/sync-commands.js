import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { DataIngestion } from '../ingestion.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';

export function addSyncCommands(program) {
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
          const { DefinitionsApply } = await import('../apply/definitions.js');
          const { CollectionsApply } = await import('../apply/collections.js');
          const { ProductsApply } = await import('../apply/products.js');
          
          // Apply definitions first (metaobject definitions before metafield definitions)
          console.log(chalk.bold('\nApplying definitions...'));
          const definitionsApply = new DefinitionsApply(database, targetClient);
          
          console.log(chalk.cyan('Applying metaobject definitions first (dependencies)...'));
          const metaobjectDefinitionsResult = await definitionsApply.applyMetaobjectDefinitions(options.verbose);
          
          console.log(chalk.cyan('Applying metafield definitions...'));
          const metafieldDefinitionsResult = await definitionsApply.applyMetafieldDefinitions(options.verbose);
          
          // Apply collections
          const collectionsApply = new CollectionsApply(database, targetClient);
          const collectionsResult = await collectionsApply.apply(options.verbose);
          
          // Then apply products
          const productsApply = new ProductsApply(database, targetClient);
          const productsResult = await productsApply.apply(options.verbose);
          
          console.log(chalk.green('\n✓ Apply phase complete'));
          console.log(`  Metafield definitions: ${metafieldDefinitionsResult.created} created, ${metafieldDefinitionsResult.skipped} skipped`);
          console.log(`  Metaobject definitions: ${metaobjectDefinitionsResult.created} created, ${metaobjectDefinitionsResult.skipped} skipped`);
          console.log(`  Collections: ${collectionsResult.created} created, ${collectionsResult.updated} updated`);
          console.log(`  Products: ${productsResult.created} created, ${productsResult.updated} updated`);
          const totalErrors = (metafieldDefinitionsResult.errors || 0) + 
                             (metaobjectDefinitionsResult.errors || 0) +
                             (collectionsResult.errors || 0) + 
                             (productsResult.errors || 0);
          if (totalErrors > 0) {
            console.log(chalk.red(`  Errors: ${totalErrors}`));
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
        const { DefinitionsApply } = await import('../apply/definitions.js');
        const { CollectionsApply } = await import('../apply/collections.js');
        const { ProductsApply } = await import('../apply/products.js');
        
        // Apply definitions first - they define the schema
        console.log(chalk.bold('\nApplying definitions...'));
        const definitionsApply = new DefinitionsApply(database, targetClient);
        
        // Apply metaobject definitions first, then metafield definitions (dependency order)
        console.log(chalk.cyan('Applying metaobject definitions first (dependencies)...'));
        const metaobjectDefinitionsResult = await definitionsApply.applyMetaobjectDefinitions(options.verbose);
        
        console.log(chalk.cyan('Applying metafield definitions...'));
        const metafieldDefinitionsResult = await definitionsApply.applyMetafieldDefinitions(options.verbose);
        
        const definitionsResult = {
          metafieldDefinitions: metafieldDefinitionsResult,
          metaobjectDefinitions: metaobjectDefinitionsResult
        };
        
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
}