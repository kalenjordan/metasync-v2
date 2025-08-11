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
    .option('-f, --fresh', 'Force full ingestion (ignore cursors, start from beginning)')
    .option('--locations', 'Ingest only locations')
    .option('--metafield-definitions', 'Ingest only metafield definitions')
    .option('--metaobject-definitions', 'Ingest only metaobject definitions')
    .option('--metaobjects', 'Ingest only metaobjects')
    .option('--collections', 'Ingest only collections')
    .option('--products', 'Ingest only products')
    .option('--definitions', 'Ingest only definitions (metafield and metaobject definitions)')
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
        
        // Determine what to ingest based on options
        const resourceTypes = [];
        if (options.locations) resourceTypes.push('locations');
        if (options.metafieldDefinitions) resourceTypes.push('metafieldDefinitions');
        if (options.metaobjectDefinitions) resourceTypes.push('metaobjectDefinitions');
        if (options.metaobjects) resourceTypes.push('metaobjects');
        if (options.collections) resourceTypes.push('collections');
        if (options.products) resourceTypes.push('products');
        if (options.definitions) {
          resourceTypes.push('metafieldDefinitions', 'metaobjectDefinitions');
        }
        
        // Clear cursors if fresh ingestion is requested
        if (options.fresh) {
          console.log(chalk.yellow('Fresh ingestion requested - clearing cursors...'));
          if (resourceTypes.length > 0) {
            // Clear cursors for specific resource types
            for (const resourceType of resourceTypes) {
              // Map resource type to cursor name
              let cursorName;
              switch (resourceType) {
                case 'locations':
                  cursorName = 'locations_ingest';
                  break;
                case 'metafieldDefinitions':
                  cursorName = 'metafield_definitions';
                  break;
                case 'metaobjectDefinitions':
                  cursorName = 'metaobject_definitions';
                  break;
                case 'metaobjects':
                  cursorName = 'metaobjects';
                  break;
                case 'collections':
                  cursorName = 'collections';
                  break;
                case 'products':
                  cursorName = 'products';
                  break;
                default:
                  cursorName = resourceType.toLowerCase();
              }
              
              database.db.prepare("DELETE FROM resource_cursors WHERE resource_type = ?").run(cursorName);
              console.log(chalk.gray(`  Cleared cursor for: ${cursorName}`));
            }
          } else {
            // Clear all ingestion cursors (not apply cursors)
            database.db.prepare("DELETE FROM resource_cursors WHERE resource_type NOT LIKE '%_apply'").run();
            console.log(chalk.gray('  Cleared all ingestion cursors'));
          }
        }
        
        let counts;
        if (resourceTypes.length > 0) {
          // Ingest specific resource types
          console.log(chalk.cyan(`Ingesting specific resources: ${resourceTypes.join(', ')}`));
          counts = await ingestion.selectiveIngest(resourceTypes, options.verbose, options.limit);
        } else {
          // Default: ingest everything
          console.log(chalk.cyan('Ingesting all resource types...'));
          counts = await ingestion.bulkIngest(options.verbose, options.limit);
        }
        
        console.log(chalk.green('\n✓ Ingestion complete'));
        if (counts.locations !== undefined) {
          console.log(`  Locations: ${counts.locations}`);
        }
        if (counts.metafieldDefinitions !== undefined) {
          console.log(`  Metafield definitions: ${counts.metafieldDefinitions}`);
        }
        if (counts.metaobjectDefinitions !== undefined) {
          console.log(`  Metaobject definitions: ${counts.metaobjectDefinitions}`);
        }
        if (counts.metaobjects !== undefined) {
          console.log(`  Metaobjects: ${counts.metaobjects}`);
        }
        if (counts.collections !== undefined) {
          console.log(`  Collections: ${counts.collections}`);
        }
        if (counts.products !== undefined) {
          console.log(`  Products: ${counts.products}`);
        }
        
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
    .description('Apply data from database to target shop')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--locations', 'Apply only locations')
    .option('--metafield-definitions', 'Apply only metafield definitions')
    .option('--metaobject-definitions', 'Apply only metaobject definitions')
    .option('--collections', 'Apply only collections')
    .option('--products', 'Apply only products')
    .option('--definitions', 'Apply only definitions (metafield and metaobject definitions)')
    .option('-f, --fresh', 'Force full apply (ignore cursors, start from beginning)')
    .option('--handle <handle>', 'Apply only a specific product by handle (for testing)')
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
        
        // Clear cursors if fresh apply is requested
        if (options.fresh) {
          console.log(chalk.yellow('Fresh apply requested - clearing cursors...'));
          
          // Determine which cursors to reset based on resource type options
          const cursorTypes = [];
          if (options.locations) cursorTypes.push('locations_apply');
          if (options.collections) cursorTypes.push('collections_apply');
          if (options.products) cursorTypes.push('products_apply');
          if (options.metafieldDefinitions || options.definitions) cursorTypes.push('metafield_definitions_apply');
          if (options.metaobjectDefinitions || options.definitions) cursorTypes.push('metaobject_definitions_apply');
          
          if (cursorTypes.length > 0) {
            // Reset specific cursors
            for (const cursorType of cursorTypes) {
              database.db.prepare("DELETE FROM resource_cursors WHERE resource_type = ?").run(cursorType);
              console.log(chalk.gray(`  Cleared cursor for: ${cursorType}`));
            }
          } else {
            // Reset all apply cursors
            database.db.prepare("DELETE FROM resource_cursors WHERE resource_type LIKE '%_apply'").run();
            console.log(chalk.gray('  Cleared all apply cursors'));
          }
        }
        
        // Check if there's data to apply
        const locationsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_locations').get().count;
        const metaobjectsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_metaobjects').get().count;
        const collectionsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_collections').get().count;
        const productsCount = database.db.prepare('SELECT COUNT(*) as count FROM source_products').get().count;
        
        if (locationsCount === 0 && metaobjectsCount === 0 && collectionsCount === 0 && productsCount === 0) {
          console.log(chalk.yellow('No data in database to apply.'));
          console.log(chalk.gray('Run "metasync sync" first to ingest data from source.'));
          database.close();
          return;
        }
        
        console.log(chalk.cyan('Data available to apply:'));
        console.log(`  Locations: ${locationsCount}`);
        console.log(`  Metaobjects: ${metaobjectsCount}`);
        console.log(`  Collections: ${collectionsCount}`);
        console.log(`  Products: ${productsCount}`);
        
        console.log(chalk.bold('\nPhase: Apply (Database → Target)'));
        
        // Determine what to apply based on options
        const applyTypes = [];
        if (options.locations) applyTypes.push('locations');
        if (options.metafieldDefinitions) applyTypes.push('metafieldDefinitions');
        if (options.metaobjectDefinitions) applyTypes.push('metaobjectDefinitions');
        if (options.collections) applyTypes.push('collections');
        if (options.products) applyTypes.push('products');
        if (options.definitions) {
          applyTypes.push('metafieldDefinitions', 'metaobjectDefinitions');
        }
        
        // Default to applying everything if no specific flags
        const applyAll = applyTypes.length === 0;
        
        if (!applyAll) {
          console.log(chalk.cyan(`Applying specific resources: ${applyTypes.join(', ')}`));
        }
        
        const targetClient = createShopifyClient(targetShop);
        
        // Import apply modules
        const { DefinitionsApply } = await import('../apply/definitions.js');
        const { LocationsApply } = await import('../apply/locations.js');
        const { CollectionsApply } = await import('../apply/collections.js');
        const { ProductsApply } = await import('../apply/products.js');
        
        let locationsResult = { created: 0, skipped: 0, errors: 0 };
        let metafieldDefinitionsResult = { created: 0, skipped: 0, errors: 0 };
        let metaobjectDefinitionsResult = { created: 0, skipped: 0, errors: 0 };
        let collectionsResult = { created: 0, updated: 0, errors: 0 };
        let productsResult = { created: 0, updated: 0, errors: 0 };
        
        // Apply locations first if requested or applying all - they're needed for inventory
        if (applyAll || applyTypes.includes('locations')) {
          console.log(chalk.cyan('\nApplying locations...'));
          const locationsApply = new LocationsApply(database, targetClient);
          locationsResult = await locationsApply.apply(options.verbose);
          
          // Continue even if there are errors with locations
          if (locationsResult.errors > 0) {
            console.log(chalk.yellow('  Some locations failed to apply, but continuing...'));
          }
        }
        
        // Apply definitions if requested or applying all
        if (applyAll || applyTypes.includes('metaobjectDefinitions') || applyTypes.includes('metafieldDefinitions')) {
          const definitionsApply = new DefinitionsApply(database, targetClient);
          
          // Apply metaobject definitions first (they're dependencies)
          if (applyAll || applyTypes.includes('metaobjectDefinitions')) {
            console.log(chalk.cyan('\nApplying metaobject definitions...'));
            metaobjectDefinitionsResult = await definitionsApply.applyMetaobjectDefinitions(options.verbose);
            
            // Stop if there was an error
            if (metaobjectDefinitionsResult.stopped) {
              console.log(chalk.red('\nStopping due to error in metaobject definitions'));
              database.close();
              return;
            }
          }
          
          // Then apply metafield definitions
          if (applyAll || applyTypes.includes('metafieldDefinitions')) {
            console.log(chalk.cyan('\nApplying metafield definitions...'));
            metafieldDefinitionsResult = await definitionsApply.applyMetafieldDefinitions(options.verbose);
            
            // Stop if there was an error
            if (metafieldDefinitionsResult.stopped) {
              console.log(chalk.red('\nStopping due to error in metafield definitions'));
              database.close();
              return;
            }
          }
        }
        
        // Apply collections if requested or applying all
        if (applyAll || applyTypes.includes('collections')) {
          console.log(chalk.cyan('\nApplying collections...'));
          const collectionsApply = new CollectionsApply(database, targetClient);
          collectionsResult = await collectionsApply.apply(options.verbose);
          
          // Stop if there was an error
          if (collectionsResult.stopped) {
            console.log(chalk.red('\nStopping due to error in collections'));
            database.close();
            return;
          }
        }
        
        // Apply products if requested or applying all
        if (applyAll || applyTypes.includes('products') || options.handle) {
          console.log(chalk.cyan('\nApplying products...'));
          const productsApply = new ProductsApply(database, targetClient);
          
          // If handle is specified, apply only that product
          if (options.handle) {
            console.log(chalk.yellow(`  Applying specific product: ${options.handle}`));
            productsResult = await productsApply.applyByHandle(options.handle, true); // Always verbose for single product
          } else {
            productsResult = await productsApply.apply(options.verbose);
          }
          
          // Stop if there was an error
          if (productsResult.stopped) {
            console.log(chalk.red('\nStopping due to error in products'));
            database.close();
            return;
          }
        }
        
        console.log(chalk.green('\n✓ Apply phase complete'));
        
        // Only show stats for what was applied
        if (applyAll || applyTypes.includes('locations')) {
          console.log(`  Locations: ${locationsResult.created} created, ${locationsResult.skipped} skipped`);
        }
        if (applyAll || applyTypes.includes('metafieldDefinitions')) {
          console.log(`  Metafield definitions: ${metafieldDefinitionsResult.created} created, ${metafieldDefinitionsResult.skipped} skipped`);
        }
        if (applyAll || applyTypes.includes('metaobjectDefinitions')) {
          console.log(`  Metaobject definitions: ${metaobjectDefinitionsResult.created} created, ${metaobjectDefinitionsResult.skipped} skipped`);
        }
        if (applyAll || applyTypes.includes('collections')) {
          console.log(`  Collections: ${collectionsResult.created} created, ${collectionsResult.updated} updated`);
        }
        if (applyAll || applyTypes.includes('products')) {
          console.log(`  Products: ${productsResult.created} created, ${productsResult.updated} updated`);
        }
        
        const totalErrors = locationsResult.errors +
                           metafieldDefinitionsResult.errors + 
                           metaobjectDefinitionsResult.errors +
                           collectionsResult.errors + 
                           productsResult.errors;
        if (totalErrors > 0) {
          console.log(chalk.red(`  Total errors: ${totalErrors}`));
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