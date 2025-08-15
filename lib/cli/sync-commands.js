import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { DataIngestion } from '../ingestion.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { parseResourceTypes as parseResourceTypesCore, clearCursors, runIngestion, runMapping, runApply } from '../sync-operations.js';

function validateTargetShop(targetShop) {
  if (targetShop.protected !== false) {
    console.error(chalk.red(`Cannot sync to protected shop "${targetShop.name}"`));
    console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
    process.exit(1);
  }
}

// Shared function to display completion message and notices
function displayCompletionAndNotices(operationName, applyResults) {
  console.log(chalk.green(`\n✓ ${operationName} complete`));
  
  if (applyResults.notices && applyResults.notices.length > 0) {
    console.log(chalk.gray('\nNotices:'));
    applyResults.notices.forEach(notice => {
      console.log(chalk.gray(`  • ${notice}`));
    });
  }
  
  console.log(chalk.gray('\n* Note: Files and metaobjects use date-based queries where > includes the exact timestamp'));
  console.log(); // Extra newline for breathing room
}

function parseResourceTypes(options) {
  return parseResourceTypesCore(options);
}

function printResults(results, includeErrors = true) {
  Object.entries(results).forEach(([key, result]) => {
    if (result && typeof result === 'object') {
      if (result.created !== undefined) {
        console.log(`  ${key}: ${result.created} created, ${result.skipped || result.updated || 0} ${result.skipped !== undefined ? 'skipped' : 'updated'}`);
      } else if (result.mapped !== undefined) {
        console.log(`  ${key} mapped: ${result.mapped}`);
      }
    } else if (typeof result === 'number') {
      console.log(`  ${key}: ${result}`);
    }
  });
  
  if (includeErrors) {
    const totalErrors = Object.values(results).reduce((sum, result) => {
      return sum + (result && typeof result === 'object' ? (result.errors || 0) : 0);
    }, 0);
    if (totalErrors > 0) {
      console.log(chalk.red(`  Errors: ${totalErrors}`));
    }
  }
}

export function addSyncCommands(program) {
  program
    .command('sync')
    .description('Sync data between Shopify stores (full pipeline: pull, map, apply)')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-l, --limit <number>', 'Limit number of items to sync', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-f, --fresh', 'Force full sync (ignore cursors, start from beginning)')
    .option('--slow', 'Slow mode with artificial delays for testing')
    .option('--locations', 'Sync only locations')
    .option('--metafield-definitions', 'Sync only metafield definitions')
    .option('--metaobject-definitions', 'Sync only metaobject definitions')
    .option('--files', 'Sync only files')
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

        console.log(chalk.bold(`\nSyncing: ${sourceShop.name} → ${targetShop.name}`));

        // Check run status
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const run = database.getCurrentRun() || database.startRun();
        
        // Handle fresh flag upfront
        if (options.fresh) {
          console.log(chalk.cyan(`Starting fresh sync... (Run ID: #${run.id})`));
          console.log(chalk.gray('  Clearing all cursors...'));
          database.db.prepare("DELETE FROM resource_cursors").run();
        } else if (run.status === 'in_progress') {
          console.log(chalk.gray(`Resuming previous sync run... (Run ID: #${run.id}, Phase: ${run.phase})`));
        } else {
          console.log(chalk.cyan(`Starting new sync run... (Run ID: #${run.id})`));
        }
        console.log();
        
        const currentPhase = run.phase || 'ingestion';
        database.close();

        // Phase 1: Ingest
        if (currentPhase === 'ingestion') {
          console.log(chalk.bold('Phase 1: Ingestion') + chalk.gray(' (Source → Database)'));
          const counts = await runIngestion(sourceShop, targetShop, options);

          // Update phase
          const db = new SyncDatabase(sourceShop.name, targetShop.name);
          const r = db.getCurrentRun();
          if (r) db.updateRunPhase(r.id, 'mapping');
          db.close();
        }

        // Phase 2: Map
        const db2 = new SyncDatabase(sourceShop.name, targetShop.name);
        const run2 = db2.getCurrentRun();
        const phase2 = run2?.phase;
        db2.close();
        
        if (phase2 === 'mapping') {
          // Only add newline if we just finished phase 1
          const prefix = currentPhase === 'ingestion' ? '\n' : '';
          console.log(chalk.bold(prefix + 'Phase 2: Mapping') + chalk.gray(' (Target → Database ID mappings)'));
          const mapResults = await runMapping(sourceShop, targetShop, options);
          
          // Update phase
          const db = new SyncDatabase(sourceShop.name, targetShop.name);
          const r = db.getCurrentRun();
          if (r) db.updateRunPhase(r.id, 'apply');
          db.close();
        }

        // Phase 3: Apply
        const db3 = new SyncDatabase(sourceShop.name, targetShop.name);
        const run3 = db3.getCurrentRun();
        const phase3 = run3?.phase;
        db3.close();
        
        if (phase3 === 'apply') {
          // Only add newline if we just finished phase 2
          const prefix = (phase2 === 'mapping') ? '\n' : '';
          console.log(chalk.bold(prefix + 'Phase 3: Apply') + chalk.gray(' (Database → Target)'));
          
          // Fresh flag already handled at the beginning
          const applyResults = await runApply(sourceShop, targetShop, options);
          displayCompletionAndNotices('Sync', applyResults);
        }

      } catch (error) {
        // Most errors are already logged by the global error handler
        // But if not (e.g., network errors), log them here
        if (!error.logged) {
          console.error(chalk.red('\nSync failed:'), error.message);
          
          // Show error details if available
          if (error.details) {
            console.error(chalk.yellow('\nDetails:'));
            Object.entries(error.details).forEach(([key, value]) => {
              if (value !== null && value !== undefined) {
                if (typeof value === 'object') {
                  console.error(chalk.gray(`  ${key}:`), JSON.stringify(value, null, 2));
                } else {
                  console.error(chalk.gray(`  ${key}:`), value);
                }
              }
            });
          }
          
          console.error(chalk.gray('\nStack trace:'));
          console.error(error.stack);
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
    .option('--files', 'Ingest only files')
    .option('--collections', 'Ingest only collections')
    .option('--products', 'Ingest only products')
    .option('--definitions', 'Ingest only definitions (metafield and metaobject definitions)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);

        console.log(chalk.bold(`\nIngesting: ${sourceShop.name} → ${targetShop.name} (database)`));
        
        // Check current run status
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const run = database.getCurrentRun() || database.startRun('ingestion');
        
        if (run.status === 'in_progress' && run.phase === 'ingestion') {
          console.log(chalk.gray(`Resuming previous ingestion... (Run ID: #${run.id})`));
        } else if (run.phase === 'apply') {
          console.log(chalk.yellow('Previous run was in apply phase. Starting new ingestion run...'));
        } else {
          console.log(chalk.cyan(`Starting new ingestion... (Run ID: #${run.id})`));
        }
        
        // Handle fresh flag upfront
        if (options.fresh) {
          console.log(chalk.gray('  Fresh ingestion requested - clearing cursors...'));
          database.db.prepare("DELETE FROM resource_cursors WHERE resource_type NOT LIKE '%_apply'").run();
        }
        console.log();
        database.close();

        const counts = await runIngestion(sourceShop, targetShop, options);
        
        console.log(chalk.gray('\n* Note: Files and metaobjects use date-based queries where > includes the exact timestamp'));
        console.log(chalk.gray('\nRun "metasync apply" to apply this data to the target shop'));
        console.log(); // Extra newline for breathing room

      } catch (error) {
        console.error(chalk.red('\nIngestion failed:'), error.message);
        console.error(chalk.gray('\nStack trace:'));
        console.error(error.stack);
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
        printResults({
          'Metafield definitions': results.metafieldDefinitions,
          'Metaobject definitions': results.metaobjectDefinitions, 
          'Metaobjects': results.metaobjects,
          'Collections': results.collections,
          'Products': results.products
        }, false);

        console.log(chalk.gray('\nMappings are saved to the database for use during apply.'));
        database.close();

      } catch (error) {
        console.error(chalk.red('\nMapping failed:'), error.message);
        console.error(chalk.gray('\nStack trace:'));
        console.error(error.stack);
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
    .option('--use-last-run', 'Use data from the last completed sync run (for testing)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);

        validateTargetShop(targetShop);

        console.log(chalk.bold(`\nApplying: ${sourceShop.name} → ${targetShop.name}`));
        
        // Check if there's data to apply
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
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
        
        database.close();
        
        const applyResults = await runApply(sourceShop, targetShop, options);
        displayCompletionAndNotices('Apply', applyResults);

      } catch (error) {
        // Most errors are already logged by the global error handler
        // But if not (e.g., network errors), log them here
        if (!error.logged) {
          console.error(chalk.red('\nApply failed:'), error.message);
          if (error.stack) {
            console.error(chalk.gray('\nStack trace:'));
            console.error(chalk.gray(error.stack));
          }
        }
        process.exit(1);
      }
    });
}
