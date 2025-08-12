import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { CollectionsDelete } from '../delete/collections.js';
import { MetaobjectsDelete } from '../delete/metaobjects.js';
import { ProductsDelete } from '../delete/products.js';

function validateTargetShop(targetShop) {
  if (targetShop.protected !== false) {
    console.error(chalk.red(`Cannot delete from protected shop "${targetShop.name}"`));
    console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
    process.exit(1);
  }
}

async function confirmDeletion(targetShopName, itemCount, itemType, extraConfirm = false) {
  const confirmText = extraConfirm 
    ? `${targetShopName} DELETE ALL`
    : targetShopName;
    
  const itemCountText = itemCount ? ` of ${itemCount} ${itemType}` : '';
  console.log(chalk.yellow(`Type "${confirmText}" to confirm deletion${itemCountText}:`));
  
  const readline = await import('readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  
  const answer = await new Promise(resolve => {
    rl.question('> ', resolve);
  });
  rl.close();
  
  if (answer !== confirmText) {
    console.log(chalk.gray('Deletion cancelled'));
    process.exit(0);
  }
}

export function addDeleteCommands(program) {
  const deleteCmd = program
    .command('delete')
    .description('Delete synced items from target store');
  
  deleteCmd
    .command('products')
    .description('Delete synced products from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Limit number of deletions', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of products to delete per batch', parseInt, 10)
    .option('-f, --force', 'Skip confirmation prompt')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        // Check if target shop is protected
        if (targetShop.protected !== false) {
          console.error(chalk.red(`Cannot delete from protected shop "${targetShop.name}"`));
          console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
          process.exit(1);
        }
        
        console.log(chalk.bold(`\n🗑️  Delete Products: ${sourceShop.name} → ${targetShop.name}\n`));
        
        if (options.dryRun) {
          console.log(chalk.yellow('DRY RUN MODE - No products will be deleted'));
        }
        
        // Confirm deletion
        if (!options.dryRun && !options.force) {
          console.log(chalk.yellow(`Type "${targetShop.name}" to confirm deletion${options.limit ? ` of ${options.limit} products` : ''}:`));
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
          const syncedProducts = database.db.prepare(`
            SELECT source_gid, target_gid, handle 
            FROM id_maps 
            WHERE resource_type = 'product' AND target_gid IS NOT NULL
            ${options.limit ? `LIMIT ${options.limit}` : ''}
          `).all();
          
          console.log(chalk.cyan(`\nWould delete ${syncedProducts.length} products:`));
          syncedProducts.forEach(p => {
            console.log(chalk.gray(`  - ${p.handle}`));
          });
          
          database.close();
          process.exit(0);
        }
        
        // Perform deletion
        const deleter = new ProductsDelete(database, targetClient);
        const results = await deleter.deleteProducts({
          limit: options.limit,
          verbose: options.verbose,
          batchSize: options.batchSize
        });
        
        database.close();
        
        if (results.deleted === 0) {
          console.log(chalk.gray('\nNo products were deleted'));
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
    .command('collections')
    .description('Delete synced collections from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Limit number of deletions', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of collections to delete per batch', parseInt, 10)
    .option('-f, --force', 'Skip confirmation prompt')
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
        if (!options.dryRun && !options.force) {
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
    .option('-f, --force', 'Skip confirmation prompt')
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
        if (!options.dryRun && !options.force) {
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
    .description('Delete ALL synced items from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-f, --force', 'Skip confirmation prompt')
    .option('--skip-products', 'Skip deleting products')
    .option('--skip-collections', 'Skip deleting collections')
    .option('--skip-metaobjects', 'Skip deleting metaobjects')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        // Check if target shop is protected
        if (targetShop.protected !== false) {
          console.error(chalk.red(`Cannot delete from protected shop "${targetShop.name}"`));
          console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
          process.exit(1);
        }
        
        console.log(chalk.bold(`\n🗑️  Delete All Synced Items: ${sourceShop.name} → ${targetShop.name}\n`));
        
        // Initialize database
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        // Count what we have to delete
        const counts = {
          products: 0,
          collections: 0,
          metaobjects: 0
        };
        
        if (!options.skipProducts) {
          const productCount = database.db.prepare(`
            SELECT COUNT(*) as count FROM id_maps 
            WHERE resource_type = 'product' AND target_gid IS NOT NULL
          `).get();
          counts.products = productCount.count;
        }
        
        if (!options.skipCollections) {
          const collectionCount = database.db.prepare(`
            SELECT COUNT(*) as count FROM id_maps 
            WHERE resource_type = 'collection' AND target_gid IS NOT NULL
          `).get();
          counts.collections = collectionCount.count;
        }
        
        if (!options.skipMetaobjects) {
          const metaobjectCount = database.db.prepare(`
            SELECT COUNT(*) as count FROM id_maps 
            WHERE resource_type = 'metaobject' AND target_gid IS NOT NULL
          `).get();
          counts.metaobjects = metaobjectCount.count;
        }
        
        const totalCount = counts.products + counts.collections + counts.metaobjects;
        
        if (totalCount === 0) {
          console.log(chalk.gray('No synced items found to delete'));
          database.close();
          process.exit(0);
        }
        
        // Show what will be deleted
        console.log(chalk.cyan('Items to delete:'));
        if (counts.products > 0) console.log(chalk.gray(`  Products: ${counts.products}`));
        if (counts.collections > 0) console.log(chalk.gray(`  Collections: ${counts.collections}`));
        if (counts.metaobjects > 0) console.log(chalk.gray(`  Metaobjects: ${counts.metaobjects}`));
        console.log(chalk.yellow(`  Total: ${totalCount} items`));
        
        if (options.dryRun) {
          console.log(chalk.yellow('\nDRY RUN MODE - No items will be deleted'));
          database.close();
          process.exit(0);
        }
        
        // Confirm deletion - require typing shop name + "DELETE ALL"
        if (!options.force) {
          console.log(chalk.yellow(`\nType "${targetShop.name} DELETE ALL" to confirm deletion of ${totalCount} items:`));
          const readline = await import('readline');
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
          });
          
          const answer = await new Promise(resolve => {
            rl.question('> ', resolve);
          });
          rl.close();
          
          if (answer !== `${targetShop.name} DELETE ALL`) {
            console.log(chalk.gray('Deletion cancelled'));
            database.close();
            process.exit(0);
          }
        }
        
        const targetClient = createShopifyClient(targetShop);
        const results = {
          products: { deleted: 0, errors: 0 },
          collections: { deleted: 0, errors: 0 },
          metaobjects: { deleted: 0, errors: 0 }
        };
        
        // Delete in reverse dependency order: products first, then collections, then metaobjects
        
        // Delete products
        if (!options.skipProducts) {
          console.log(chalk.bold('\n📦 Deleting products...'));
          if (counts.products > 0) {
            const productsDeleter = new ProductsDelete(database, targetClient);
            results.products = await productsDeleter.deleteProducts({
              verbose: options.verbose,
              batchSize: 10
            });
          } else {
            console.log(chalk.gray('  No products to delete'));
          }
        }
        
        // Delete collections  
        if (!options.skipCollections) {
          console.log(chalk.bold('\n📁 Deleting collections...'));
          if (counts.collections > 0) {
            const collectionsDeleter = new CollectionsDelete(database, targetClient);
            results.collections = await collectionsDeleter.deleteCollections({
              verbose: options.verbose,
              batchSize: 10
            });
          } else {
            console.log(chalk.gray('  No collections to delete'));
          }
        }
        
        // Delete metaobjects
        if (!options.skipMetaobjects) {
          console.log(chalk.bold('\n🔷 Deleting metaobjects...'));
          if (counts.metaobjects > 0) {
            const metaobjectsDeleter = new MetaobjectsDelete(database, targetClient);
            results.metaobjects = await metaobjectsDeleter.deleteMetaobjects({
              verbose: options.verbose,
              batchSize: 10
            });
          } else {
            console.log(chalk.gray('  No metaobjects to delete'));
          }
        }
        
        // Summary
        console.log(chalk.bold('\n✓ Delete all operation complete'));
        
        const totalDeleted = results.products.deleted + results.collections.deleted + results.metaobjects.deleted;
        const totalErrors = results.products.errors + results.collections.errors + results.metaobjects.errors;
        
        if (results.products.deleted > 0) {
          console.log(chalk.green(`  Products deleted: ${results.products.deleted}`));
        }
        if (results.collections.deleted > 0) {
          console.log(chalk.green(`  Collections deleted: ${results.collections.deleted}`));
        }
        if (results.metaobjects.deleted > 0) {
          console.log(chalk.green(`  Metaobjects deleted: ${results.metaobjects.deleted}`));
        }
        
        console.log(chalk.green(`  Total deleted: ${totalDeleted}`));
        
        if (totalErrors > 0) {
          console.log(chalk.red(`  Total errors: ${totalErrors}`));
        }
        
        database.close();
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        if (options.verbose && error.stack) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
}