import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { CollectionsDelete } from '../delete/collections.js';
import { MetaobjectsDelete } from '../delete/metaobjects.js';

export function addDeleteCommands(program) {
  const deleteCmd = program
    .command('delete')
    .description('Delete synced items from target store');
  
  deleteCmd
    .command('collections')
    .description('Delete synced collections from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Limit number of deletions', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of collections to delete per batch', parseInt, 10)
    .option('--dry-run', 'Preview what would be deleted without actually deleting')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        // Check if target shop is protected
        if (targetShop.protected !== false) {
          console.error(chalk.red(`Cannot delete from protected shop "${targetShop.name}"`));
          console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
          process.exit(1);
        }
        
        console.log(chalk.bold(`\n🗑️  Delete Collections: ${sourceShop.name} → ${targetShop.name}\n`));
        
        if (options.dryRun) {
          console.log(chalk.yellow('DRY RUN MODE - No collections will be deleted'));
        }
        
        // Confirm deletion
        if (!options.dryRun) {
          console.log(chalk.yellow(`Type "${targetShop.name}" to confirm deletion${options.limit ? ` of ${options.limit} collections` : ''}:`));
          const readline = await import('readline');
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
          });
          
          const answer = await new Promise(resolve => {
            rl.question('> ', resolve);
          });
          rl.close();
          
          if (answer !== targetShop.name) {
            console.log(chalk.gray('Deletion cancelled'));
            process.exit(0);
          }
        }
        
        // Initialize database and client
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const targetClient = createShopifyClient(targetShop);
        
        if (options.dryRun) {
          // Dry run - just show what would be deleted
          const syncedCollections = database.db.prepare(`
            SELECT source_gid, target_gid, handle 
            FROM id_maps 
            WHERE resource_type = 'collection' AND target_gid IS NOT NULL
            ${options.limit ? `LIMIT ${options.limit}` : ''}
          `).all();
          
          console.log(chalk.cyan(`\nWould delete ${syncedCollections.length} collections:`));
          syncedCollections.forEach(c => {
            console.log(chalk.gray(`  - ${c.handle}`));
          });
          
          database.close();
          process.exit(0);
        }
        
        // Perform deletion
        const deleter = new CollectionsDelete(database, targetClient);
        const results = await deleter.deleteCollections({
          limit: options.limit,
          verbose: options.verbose,
          batchSize: options.batchSize
        });
        
        database.close();
        
        if (results.deleted === 0) {
          console.log(chalk.gray('\nNo collections were deleted'));
        }
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        if (options.verbose && error.stack) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
  
  deleteCmd
    .command('metaobjects')
    .description('Delete synced metaobjects from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Limit number of deletions', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of metaobjects to delete per batch', parseInt, 10)
    .option('--type <type>', 'Filter to specific metaobject type')
    .option('--dry-run', 'Preview what would be deleted without actually deleting')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        // Check if target shop is protected
        if (targetShop.protected !== false) {
          console.error(chalk.red(`Cannot delete from protected shop "${targetShop.name}"`));
          console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
          process.exit(1);
        }
        
        console.log(chalk.bold(`\n🗑️  Delete Metaobjects: ${sourceShop.name} → ${targetShop.name}\n`));
        
        if (options.dryRun) {
          console.log(chalk.yellow('DRY RUN MODE - No metaobjects will be deleted'));
        }
        
        // Confirm deletion
        if (!options.dryRun) {
          console.log(chalk.yellow(`Type "${targetShop.name}" to confirm deletion${options.limit ? ` of ${options.limit} metaobjects` : ''}:`));
          const readline = await import('readline');
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
          });
          
          const answer = await new Promise(resolve => {
            rl.question('> ', resolve);
          });
          rl.close();
          
          if (answer !== targetShop.name) {
            console.log(chalk.gray('Deletion cancelled'));
            process.exit(0);
          }
        }
        
        // Initialize database and client
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const targetClient = createShopifyClient(targetShop);
        
        if (options.dryRun) {
          // Dry run - just show what would be deleted
          let query = `
            SELECT source_gid, target_gid, aux_key as type_handle
            FROM id_maps
            WHERE resource_type = 'metaobject' AND target_gid IS NOT NULL
          `;
          
          if (options.type) {
            query += ` AND aux_key LIKE '${options.type}:%'`;
          }
          
          if (options.limit) {
            query += ` LIMIT ${options.limit}`;
          }
          
          const syncedMetaobjects = database.db.prepare(query).all();
          
          console.log(chalk.cyan(`\nWould delete ${syncedMetaobjects.length} metaobjects:`));
          
          // Group by type
          const typeGroups = {};
          syncedMetaobjects.forEach(m => {
            const [type] = m.type_handle ? m.type_handle.split(':') : ['unknown'];
            if (!typeGroups[type]) {
              typeGroups[type] = [];
            }
            typeGroups[type].push(m.type_handle);
          });
          
          Object.entries(typeGroups).forEach(([type, handles]) => {
            console.log(chalk.gray(`  ${type}: ${handles.length} metaobjects`));
            if (options.verbose) {
              handles.forEach(h => console.log(chalk.gray(`    - ${h}`)));
            }
          });
          
          database.close();
          process.exit(0);
        }
        
        // Perform deletion
        const deleter = new MetaobjectsDelete(database, targetClient);
        const results = await deleter.deleteMetaobjects({
          limit: options.limit,
          verbose: options.verbose,
          batchSize: options.batchSize,
          type: options.type
        });
        
        database.close();
        
        if (results.deleted === 0) {
          console.log(chalk.gray('\nNo metaobjects were deleted'));
        }
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        if (options.verbose && error.stack) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
  
  deleteCmd
    .command('all')
    .description('Delete ALL synced items from target store (collections, products, etc)')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .action(async (options) => {
      console.log(chalk.yellow('Delete all functionality not yet implemented'));
      console.log(chalk.gray('Currently collections and metaobjects deletion is supported'));
      console.log(chalk.gray('Use: metasync delete collections'));
      console.log(chalk.gray('Use: metasync delete metaobjects'));
    });
}