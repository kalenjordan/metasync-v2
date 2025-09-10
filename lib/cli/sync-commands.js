import chalk from 'chalk';
import { Command } from 'commander';
import { SyncDatabase } from '../database.js';
import { DataIngestion } from '../ingestion.js';
import { createShopifyClient } from '../shopify.js';
import { getShops, formatShopPair } from './utils.js';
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

export function createSyncCommand() {
  const syncCommand = new Command('sync')
    .description('Run full sync pipeline (ingest + apply)')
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
    .option('--active', 'Only sync active products (requires --products flag)')
    .option('--publications', 'Sync only publications')
    .option('--pages', 'Sync only pages')
    .option('--menus', 'Sync only menus')
    .option('--definitions', 'Sync only definitions (metafield and metaobject definitions)')
    .action(async (options) => {
      try {
        // Validate --active flag usage
        if (options.active && !options.products) {
          console.error(chalk.red('The --active flag can only be used with --products'));
          process.exit(1);
        }

        const { sourceShop, targetShop } = await getShops(options);

        // Check if target shop is protected (default is true if not explicitly set to false)
        if (targetShop.protected !== false) {
          console.error(chalk.red(`Cannot sync to protected shop "${targetShop.name}"`));
          console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
          process.exit(1);
        }

        console.log('\n' + formatShopPair(sourceShop, targetShop, 'Syncing'));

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
          if (r) db.updateRunPhase(r.id, 'apply');
          db.close();
        }

        // Phase 2: Apply
        const db2 = new SyncDatabase(sourceShop.name, targetShop.name);
        const run2 = db2.getCurrentRun();
        const phase2 = run2?.phase;
        db2.close();

        if (phase2 === 'apply') {
          // Only add newline if we just finished phase 1
          const prefix = currentPhase === 'ingestion' ? '\n' : '';
          console.log(chalk.bold(prefix + 'Phase 2: Apply') + chalk.gray(' (Database → Target)'));

          // Fresh flag already handled at the beginning
          const applyResults = await runApply(sourceShop, targetShop, options);
          displayCompletionAndNotices('Sync', applyResults);
        }

      } catch (error) {
        // Most errors are already logged by the global error handler
        // But if not (e.g., network errors), log them here
        if (!error.logged) {
          if (error.name === 'UserWorkflowError') {
            console.error(chalk.red('\n\nCan\'t sync products yet.'), error.message);
            console.log(); // new line
          } else {
            console.error(chalk.red('\nSync failed:'), error.message);
          }

          // Show error details if available and meaningful
          if (error.details && error.name !== 'UserWorkflowError') {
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

          // Show stack trace for non-workflow errors only
          if (error.name !== 'UserWorkflowError') {
            console.error(chalk.gray('\nStack trace:'));
            console.error(error.stack);
          }
        }
        process.exit(1);
      }
    });

  return syncCommand;
}

export function createIngestCommand() {
  const ingestCommand = new Command('ingest')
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
    .option('--active', 'Only ingest active products (requires --products flag)')
    .option('--publications', 'Ingest only publications')
    .option('--pages', 'Ingest only pages')
    .option('--menus', 'Ingest only menus')
    .option('--definitions', 'Ingest only definitions (metafield and metaobject definitions)')
    .action(async (options) => {
      try {
        // Validate --active flag usage
        if (options.active && !options.products) {
          console.error(chalk.red('The --active flag can only be used with --products'));
          process.exit(1);
        }

        const { sourceShop, targetShop } = await getShops(options);

        console.log('\n' + formatShopPair(sourceShop, targetShop, 'Ingesting'));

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

        console.log(chalk.gray('\nRun "metasync apply" to apply this data to the target shop'));
        console.log(); // Extra newline for breathing room

      } catch (error) {
        console.error(chalk.red('\nIngestion failed:'), error.message);
        console.error(chalk.gray('\nStack trace:'));
        console.error(error.stack);
        process.exit(1);
      }
    });

  return ingestCommand;
}

export function createApplyCommand() {
  const applyCommand = new Command('apply')
    .alias('push')
    .description('Push data from database to target shop')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--locations', 'Apply only locations')
    .option('--metafield-definitions', 'Apply only metafield definitions')
    .option('--metaobject-definitions', 'Apply only metaobject definitions')
    .option('--metaobjects', 'Apply only metaobjects')
    .option('--collections', 'Apply only collections')
    .option('--products', 'Apply only products')
    .option('--publications', 'Apply only publications')
    .option('--pages', 'Apply only pages')
    .option('--menus', 'Apply only menus')
    .option('--definitions', 'Apply only definitions (metafield and metaobject definitions)')
    .option('-f, --fresh', 'Force full apply (ignore cursors, start from beginning)')
    .option('--handle <handle>', 'Apply only a specific product by handle (for testing)')
    .option('--use-last-run', 'Use data from the last completed sync run (for testing)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);

        validateTargetShop(targetShop);

        console.log('\n' + formatShopPair(sourceShop, targetShop, 'Applying'));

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

  return applyCommand;
}

// Backward compatibility wrapper - can be removed later
export function addSyncCommands(program) {
  program.addCommand(createSyncCommand());
  program.addCommand(createIngestCommand());
  program.addCommand(createApplyCommand());
}
