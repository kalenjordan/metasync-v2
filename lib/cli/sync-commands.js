import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { DataIngestion } from '../ingestion.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';

export function addSyncCommands(program) {
  program
    .command('sync')
    .description('Sync data between Shopify stores (full pipeline: pull, map, apply)')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-l, --limit <number>', 'Limit number of items to sync', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--locations', 'Sync only locations')
    .option('--metafield-definitions', 'Sync only metafield definitions')
    .option('--metaobject-definitions', 'Sync only metaobject definitions')
    .option('--metaobjects', 'Sync only metaobjects')
    .option('--collections', 'Sync only collections')
    .option('--products', 'Sync only products')
    .option('--definitions', 'Sync only definitions (metafield and metaobject definitions)')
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
        
        // Determine what resources to sync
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
        
        // Phase 1: Ingest data from source
        if (run.phase === 'ingestion' || !run.phase) {
          database.updateRunPhase(run.id, 'ingestion');
          
          const sourceClient = createShopifyClient(sourceShop);
          const ingestion = new DataIngestion(sourceClient, database);
          
          console.log(chalk.bold('\nPhase 1: Ingestion (Source → Database)'));
          
          let counts;
          if (resourceTypes.length > 0) {
            // Ingest specific resource types
            console.log(chalk.cyan(`Ingesting specific resources: ${resourceTypes.join(', ')}`));
            counts = await ingestion.selectiveIngest(resourceTypes, options.verbose, options.limit);
          } else {
            // Default: ingest everything
            counts = await ingestion.bulkIngest(options.verbose, options.limit);
          }
          
          console.log(chalk.green('\n✓ Ingestion complete'));
          if (counts.locations !== undefined) console.log(`  Locations: ${counts.locations}`);
          if (counts.metafieldDefinitions !== undefined) console.log(`  Metafield definitions: ${counts.metafieldDefinitions}`);
          if (counts.metaobjectDefinitions !== undefined) console.log(`  Metaobject definitions: ${counts.metaobjectDefinitions}`);
          if (counts.metaobjects !== undefined) console.log(`  Metaobjects: ${counts.metaobjects}`);
          if (counts.collections !== undefined) console.log(`  Collections: ${counts.collections}`);
          if (counts.products !== undefined) console.log(`  Products: ${counts.products}`);
          
          // Update phase to mapping
          database.updateRunPhase(run.id, 'mapping');
          run.phase = 'mapping';  // Update local run object
        }
        
        // Phase 2: Map existing resources
        if (run.phase === 'mapping') {
          console.log(chalk.bold('\nPhase 2: Mapping (Target → Database ID mappings)'));
          
          const targetClient = createShopifyClient(targetShop);
          
          // Map definitions and entities if they're being synced
          const shouldMapMetafieldDefs = resourceTypes.length === 0 || resourceTypes.includes('metafield-definitions');
          const shouldMapMetaobjectDefs = resourceTypes.length === 0 || resourceTypes.includes('metaobject-definitions');
          const shouldMapMetaobjects = resourceTypes.length === 0 || resourceTypes.includes('metaobjects');
          const shouldMapCollections = resourceTypes.length === 0 || resourceTypes.includes('collections');
          const shouldMapProducts = resourceTypes.length === 0 || resourceTypes.includes('products');
          
          if (shouldMapMetafieldDefs || shouldMapMetaobjectDefs || shouldMapMetaobjects || shouldMapCollections || shouldMapProducts) {
            if (shouldMapMetafieldDefs) {
              const { MetafieldDefinitionsMapper } = await import('../mapping/metafields.js');
              const metafieldDefinitionsMapper = new MetafieldDefinitionsMapper(database, targetClient);
              const result = await metafieldDefinitionsMapper.mapMetafieldDefinitions(options.verbose);
              console.log(`  Metafield definitions mapped: ${result.mapped}`);
            }
            
            if (shouldMapMetaobjectDefs) {
              const { MetaobjectDefinitionsMapper } = await import('../mapping/definitions.js');
              const metaobjectDefinitionsMapper = new MetaobjectDefinitionsMapper(database, targetClient);
              const result = await metaobjectDefinitionsMapper.mapMetaobjectDefinitions(options.verbose);
              console.log(`  Metaobject definitions mapped: ${result.mapped}`);
            }
            
            if (shouldMapMetaobjects) {
              const { MetaobjectsMapper } = await import('../mapping/metaobjects.js');
              const metaobjectsMapper = new MetaobjectsMapper(database, targetClient);
              const result = await metaobjectsMapper.mapMetaobjects(options.verbose);
              console.log(`  Metaobjects mapped: ${result.mapped}`);
            }
            
            if (shouldMapCollections) {
              const { CollectionsMapper } = await import('../mapping/collections.js');
              const collectionsMapper = new CollectionsMapper(database, targetClient);
              const result = await collectionsMapper.mapCollections(options.verbose);
              console.log(`  Collections mapped: ${result.mapped}`);
            }
            
            if (shouldMapProducts) {
              const { ProductsMapper } = await import('../mapping/products.js');
              const productsMapper = new ProductsMapper(database, targetClient);
              const result = await productsMapper.mapProducts(options.verbose);
              console.log(`  Products mapped: ${result.mapped}`);
            }
          }
          
          // Update phase to apply
          database.updateRunPhase(run.id, 'apply');
          run.phase = 'apply';  // Update local run object
        }
        
        // Phase 3: Apply to target
        if (run.phase === 'apply') {
          console.log(chalk.bold('\nPhase 3: Apply (Database → Target)'));
          
          const targetClient = createShopifyClient(targetShop);
          
          // Import apply modules
          const { DefinitionsApply } = await import('../apply/definitions.js');
          const { CollectionsApplyBatched } = await import('../apply/collections-batched.js');
          const { ProductsApply } = await import('../apply/products.js');
          const { LocationsApply } = await import('../apply/locations.js');
          
          // Determine what to apply
          const applyAll = resourceTypes.length === 0;
          let metafieldDefinitionsResult = { created: 0, skipped: 0, errors: 0 };
          let metaobjectDefinitionsResult = { created: 0, skipped: 0, errors: 0 };
          let collectionsResult = { created: 0, updated: 0, errors: 0 };
          let productsResult = { created: 0, updated: 0, errors: 0 };
          let locationsResult = { created: 0, errors: 0 };
          
          // Apply locations if requested
          if (applyAll || resourceTypes.includes('locations')) {
            console.log(chalk.cyan('Applying locations...'));
            const locationsApply = new LocationsApply(database, targetClient);
            locationsResult = await locationsApply.apply(options.verbose);
          }
          
          // Apply definitions if requested
          if (applyAll || resourceTypes.includes('metaobjectDefinitions') || resourceTypes.includes('metafieldDefinitions')) {
            const definitionsApply = new DefinitionsApply(database, targetClient, { skipAutoMapping: true });
            
            if (applyAll || resourceTypes.includes('metaobjectDefinitions')) {
              console.log(chalk.cyan('Applying metaobject definitions...'));
              metaobjectDefinitionsResult = await definitionsApply.applyMetaobjectDefinitions(options.verbose);
            }
            
            if (applyAll || resourceTypes.includes('metafieldDefinitions')) {
              console.log(chalk.cyan('Applying metafield definitions...'));
              metafieldDefinitionsResult = await definitionsApply.applyMetafieldDefinitions(options.verbose);
            }
          }
          
          // Apply collections if requested
          if (applyAll || resourceTypes.includes('collections')) {
            console.log(chalk.cyan('Applying collections...'));
            const collectionsApply = new CollectionsApplyBatched(database, targetClient, { skipAutoMapping: true });
            collectionsResult = await collectionsApply.apply(options.verbose);
          }
          
          // Apply products if requested
          if (applyAll || resourceTypes.includes('products')) {
            console.log(chalk.cyan('Applying products...'));
            const productsApply = new ProductsApply(database, targetClient, { skipAutoMapping: true });
            productsResult = await productsApply.apply(options.verbose);
          }
          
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
    .alias('pull')
    .description('Pull data from source shop to database (ingestion phase only)')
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
    .command('map')
    .description('Map existing entities from target shop to source data (creates ID mappings)')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--metafield-definitions', 'Map only metafield definitions')
    .option('--metaobject-definitions', 'Map only metaobject definitions')
    .option('--metaobjects', 'Map only metaobjects')
    .option('--collections', 'Map only collections')
    .option('--products', 'Map only products')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\nMapping: ${sourceShop.name} → ${targetShop.name}\n`));
        
        // Initialize database
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const targetClient = createShopifyClient(targetShop);
        
        console.log(chalk.bold('Phase: Mapping (Target → Database ID mappings)'));
        console.log(chalk.gray('This creates mappings between source and target entities with matching handles.\n'));
        
        // Determine what to map
        const mapAll = !options.metafieldDefinitions && !options.metaobjectDefinitions && !options.metaobjects && !options.collections && !options.products;
        const results = {};
        
        // Map metafield definitions
        if (mapAll || options.metafieldDefinitions) {
          const { MetafieldDefinitionsMapper } = await import('../mapping/metafields.js');
          const metafieldDefinitionsMapper = new MetafieldDefinitionsMapper(database, targetClient);
          results.metafieldDefinitions = await metafieldDefinitionsMapper.mapMetafieldDefinitions(options.verbose);
        }
        
        // Map metaobject definitions
        if (mapAll || options.metaobjectDefinitions) {
          const { MetaobjectDefinitionsMapper } = await import('../mapping/definitions.js');
          const metaobjectDefinitionsMapper = new MetaobjectDefinitionsMapper(database, targetClient);
          results.metaobjectDefinitions = await metaobjectDefinitionsMapper.mapMetaobjectDefinitions(options.verbose);
        }
        
        // Map metaobjects
        if (mapAll || options.metaobjects) {
          const { MetaobjectsMapper } = await import('../mapping/metaobjects.js');
          const metaobjectsMapper = new MetaobjectsMapper(database, targetClient);
          results.metaobjects = await metaobjectsMapper.mapMetaobjects(options.verbose);
        }
        
        // Map collections
        if (mapAll || options.collections) {
          const { CollectionsMapper } = await import('../mapping/collections.js');
          const collectionsMapper = new CollectionsMapper(database, targetClient);
          results.collections = await collectionsMapper.mapCollections(options.verbose);
        }
        
        // Map products
        if (mapAll || options.products) {
          const { ProductsMapper } = await import('../mapping/products.js');
          const productsMapper = new ProductsMapper(database, targetClient);
          results.products = await productsMapper.mapProducts(options.verbose);
        }
        
        console.log(chalk.green('\n✓ Mapping complete'));
        if (results.metafieldDefinitions) {
          console.log(`  Metafield definitions mapped: ${results.metafieldDefinitions.mapped}`);
        }
        if (results.metaobjectDefinitions) {
          console.log(`  Metaobject definitions mapped: ${results.metaobjectDefinitions.mapped}`);
        }
        if (results.metaobjects) {
          console.log(`  Metaobjects mapped: ${results.metaobjects.mapped}`);
        }
        if (results.collections) {
          console.log(`  Collections mapped: ${results.collections.mapped}`);
        }
        if (results.products) {
          console.log(`  Products mapped: ${results.products.mapped}`);
        }
        
        console.log(chalk.gray('\nMappings are saved to the database for use during apply.'));
        database.close();
        
      } catch (error) {
        console.error(chalk.red('Mapping failed:'), error.message);
        if (options.verbose) {
          console.error(error);
        }
        process.exit(1);
      }
    });

  program
    .command('apply')
    .alias('push')
    .description('Push data from database to target shop (uses pre-computed mappings from "ms map")')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--locations', 'Apply only locations')
    .option('--metafield-definitions', 'Apply only metafield definitions')
    .option('--metaobject-definitions', 'Apply only metaobject definitions')
    .option('--metaobjects', 'Apply only metaobjects')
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
          if (options.metaobjects) cursorTypes.push('metaobjects_apply');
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
        if (options.metaobjects) applyTypes.push('metaobjects');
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
        const { MetaobjectsApply } = await import('../apply/metaobjects.js');
        const { CollectionsApplyBatched } = await import('../apply/collections-batched.js');
        const { ProductsApply } = await import('../apply/products.js');
        
        let locationsResult = { created: 0, skipped: 0, errors: 0 };
        let metafieldDefinitionsResult = { created: 0, skipped: 0, errors: 0 };
        let metaobjectDefinitionsResult = { created: 0, skipped: 0, errors: 0 };
        let metaobjectsResult = { created: 0, updated: 0, errors: 0 };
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
          const definitionsApply = new DefinitionsApply(database, targetClient, { skipAutoMapping: true });
          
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
        
        // Apply metaobjects if requested or applying all
        if (applyAll || applyTypes.includes('metaobjects')) {
          console.log(chalk.cyan('\nApplying metaobjects...'));
          const metaobjectsApply = new MetaobjectsApply(database, targetClient, {
            skipAutoMapping: true  // Always skip auto-mapping, use pre-computed mappings only
          });
          metaobjectsResult = await metaobjectsApply.apply(options.verbose);
          
          // Stop if there was an error
          if (metaobjectsResult.stopped) {
            console.log(chalk.red('\nStopping due to error in metaobjects'));
            database.close();
            return;
          }
        }
        
        // Apply collections if requested or applying all
        if (applyAll || applyTypes.includes('collections')) {
          console.log(chalk.cyan('\nApplying collections...'));
          const collectionsApply = new CollectionsApplyBatched(database, targetClient, {
            skipAutoMapping: true  // Always skip auto-mapping, use pre-computed mappings only
          });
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
          const productsApply = new ProductsApply(database, targetClient, { 
            skipAutoMapping: true  // Always skip auto-mapping, use pre-computed mappings only
          });
          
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
        if (applyAll || applyTypes.includes('metaobjects')) {
          console.log(`  Metaobjects: ${metaobjectsResult.created} created, ${metaobjectsResult.updated} updated`);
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
                           metaobjectsResult.errors +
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