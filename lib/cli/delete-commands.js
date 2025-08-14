import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { readConfig } from '../config.js';
import { CollectionsDelete } from '../delete/collections.js';
import { MetaobjectsDelete } from '../delete/metaobjects.js';
import { ProductsDelete } from '../delete/products.js';
import { FilesDelete } from '../delete/files.js';
import { batchWithThrottling } from '../utils/throttle-handler.js';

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
  const cleanupCmd = program
    .command('cleanup')
    .description('Delete synced items from target store (based on database mappings)');
  
  cleanupCmd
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
  
  cleanupCmd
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
  
  cleanupCmd
    .command('files')
    .description('Delete synced files from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Limit number of deletions', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of files to delete per batch', parseInt, 10)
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
        
        console.log(chalk.bold(`\n🗑️  Delete Files: ${sourceShop.name} → ${targetShop.name}\n`));
        
        if (options.dryRun) {
          console.log(chalk.yellow('DRY RUN MODE - No files will be deleted'));
        }
        
        // Confirm deletion
        if (!options.dryRun && !options.force) {
          console.log(chalk.yellow(`Type "${targetShop.name}" to confirm deletion${options.limit ? ` of ${options.limit} files` : ''}:`));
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
          const syncedFiles = database.db.prepare(`
            SELECT source_gid, target_gid, handle 
            FROM id_maps 
            WHERE resource_type = 'file' AND target_gid IS NOT NULL
            ${options.limit ? `LIMIT ${options.limit}` : ''}
          `).all();
          
          console.log(chalk.cyan(`\nWould delete ${syncedFiles.length} files:`));
          syncedFiles.forEach(f => {
            console.log(chalk.gray(`  - ${f.handle || f.target_gid}`));
          });
          
          database.close();
          process.exit(0);
        }
        
        // Perform deletion
        const deleter = new FilesDelete(database, targetClient);
        const results = await deleter.deleteFiles({
          limit: options.limit,
          verbose: options.verbose,
          batchSize: options.batchSize
        });
        
        database.close();
        
        if (results.deleted === 0) {
          console.log(chalk.gray('\nNo files were deleted'));
        }
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        if (options.verbose && error.stack) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
  
  cleanupCmd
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
  
  cleanupCmd
    .command('all')
    .description('Delete ALL synced items from target store')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-f, --force', 'Skip confirmation prompt')
    .option('--skip-products', 'Skip deleting products')
    .option('--skip-collections', 'Skip deleting collections')
    .option('--skip-metaobjects', 'Skip deleting metaobjects')
    .option('--skip-files', 'Skip deleting files')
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
          metaobjects: 0,
          files: 0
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
        
        if (!options.skipFiles) {
          const fileCount = database.db.prepare(`
            SELECT COUNT(*) as count FROM id_maps 
            WHERE resource_type = 'file' AND target_gid IS NOT NULL
          `).get();
          counts.files = fileCount.count;
        }
        
        const totalCount = counts.products + counts.collections + counts.metaobjects + counts.files;
        
        if (totalCount === 0) {
          console.log(chalk.gray('No synced items found to delete'));
          database.close();
          process.exit(0);
        }
        
        // Show what will be deleted
        console.log(chalk.cyan('Items to delete:'));
        if (counts.files > 0) console.log(chalk.gray(`  Files: ${counts.files}`));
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
          files: { deleted: 0, errors: 0 },
          products: { deleted: 0, errors: 0 },
          collections: { deleted: 0, errors: 0 },
          metaobjects: { deleted: 0, errors: 0 }
        };
        
        // Delete in reverse dependency order: files first, then products, then collections, then metaobjects
        
        // Delete files first (they can be referenced by products/metaobjects)
        if (!options.skipFiles) {
          console.log(chalk.bold('\n🖼️ Deleting files...'));
          if (counts.files > 0) {
            const filesDeleter = new FilesDelete(database, targetClient);
            results.files = await filesDeleter.deleteFiles({
              verbose: options.verbose,
              batchSize: 10
            });
          } else {
            console.log(chalk.gray('  No files to delete'));
          }
        }
        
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
        
        const totalDeleted = results.files.deleted + results.products.deleted + results.collections.deleted + results.metaobjects.deleted;
        const totalErrors = results.files.errors + results.products.errors + results.collections.errors + results.metaobjects.errors;
        
        if (results.files.deleted > 0) {
          console.log(chalk.green(`  Files deleted: ${results.files.deleted}`));
        }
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
  
  // New delete command that deletes ALL products (not just synced ones)
  program
    .command('delete')
    .description('Delete ALL products from target store (use with extreme caution)')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of products to delete per batch', parseInt, 25)
    .option('-f, --force', 'Skip confirmation prompt')
    .action(async (options) => {
      try {
        // Only need target shop for this operation
        const config = await readConfig();
        
        let targetShop;
        if (options.target) {
          targetShop = config.shops.find(s => s.name === options.target);
          if (!targetShop) {
            console.error(chalk.red(`Target shop "${options.target}" not found`));
            process.exit(1);
          }
        } else {
          targetShop = config.shops.find(s => s.defaultTarget);
          if (!targetShop) {
            console.error(chalk.red('No target shop specified and no default target configured'));
            console.log(chalk.gray('Use -t to specify a target shop or set defaultTarget: true in config'));
            process.exit(1);
          }
        }
        
        // Check if target shop is protected
        if (targetShop.protected !== false) {
          console.error(chalk.red(`Cannot delete from protected shop "${targetShop.name}"`));
          console.log(chalk.red('Target shop is protected. Set "protected: false" in config to allow writes.'));
          process.exit(1);
        }
        
        console.log(chalk.bold(`\n🗑️  Delete ALL Products from ${targetShop.name}\n`));
        console.log(chalk.red.bold('⚠️  WARNING: This will delete ALL products, not just synced ones!'));
        
        // Get product count from target store
        const targetClient = createShopifyClient(targetShop);
        
        const countQuery = `
          query GetProductCount {
            productsCount {
              count
            }
          }
        `;
        
        const countResponse = await targetClient.request(countQuery, {});
        const totalProducts = countResponse.data.productsCount.count;
        
        if (totalProducts === 0) {
          console.log(chalk.gray('No products found in target store'));
          process.exit(0);
        }
        
        console.log(chalk.yellow(`Found ${totalProducts} products in ${targetShop.name}`));
        
        // Confirm deletion - require typing shop name + "DELETE ALL PRODUCTS"
        if (!options.force) {
          console.log(chalk.red.bold(`\n⚠️  This action cannot be undone!`));
          console.log(chalk.yellow(`Type "${targetShop.name} DELETE ALL PRODUCTS" to confirm:`));
          const readline = await import('readline');
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
          });
          
          const answer = await new Promise(resolve => {
            rl.question('> ', resolve);
          });
          rl.close();
          
          if (answer !== `${targetShop.name} DELETE ALL PRODUCTS`) {
            console.log(chalk.gray('Deletion cancelled'));
            process.exit(0);
          }
        }
        
        console.log(chalk.cyan('\nStarting deletion...'));
        console.log(chalk.gray(`  Deleting in batches of ${options.batchSize}`));
        
        let deleted = 0;
        let errors = 0;
        let jobs = [];
        let hasNextPage = true;
        let cursor = null;
        let batchNumber = 0;
        
        while (hasNextPage) {
          batchNumber++;
          
          // Fetch products in batches
          if (options.verbose) {
            console.log(chalk.gray(`\n  Fetching batch ${batchNumber}...`));
          }
          
          const fetchQuery = `
            query GetProducts($first: Int!, $after: String) {
              products(first: $first, after: $after) {
                edges {
                  node {
                    id
                    title
                    handle
                  }
                  cursor
                }
                pageInfo {
                  hasNextPage
                }
              }
            }
          `;
          
          let fetchResponse;
          try {
            fetchResponse = await targetClient.request(fetchQuery, {
              variables: {
                first: options.batchSize,
                after: cursor
              }
            });
          } catch (error) {
            console.error(chalk.red(`\n  ✗ Error fetching products: ${error.message}`));
            break;
          }
          
          const products = fetchResponse.data.products.edges;
          hasNextPage = fetchResponse.data.products.pageInfo.hasNextPage;
          
          if (products.length === 0) break;
          
          cursor = products[products.length - 1].cursor;
          
          // Delete products using throttle-aware batch processing
          const deleteOperation = async ({ node: product }) => {
            const deleteQuery = `
              mutation DeleteProduct($id: ID!) {
                productDelete(input: { id: $id }, synchronous: false) {
                  deletedProductId
                  userErrors {
                    field
                    message
                  }
                }
              }
            `;
            
            const deleteResponse = await targetClient.request(deleteQuery, {
              variables: { id: product.id }
            });
            
            if (deleteResponse.data.productDelete.userErrors?.length > 0) {
              if (options.verbose) {
                console.log(chalk.red(`  ✗ Failed to delete ${product.handle}: ${deleteResponse.data.productDelete.userErrors[0].message}`));
              }
              return { success: false, handle: product.handle, error: deleteResponse.data.productDelete.userErrors[0].message };
            } else {
              if (options.verbose) {
                console.log(chalk.gray(`  ✓ Deleted ${product.handle}`));
              }
              return { success: true, handle: product.handle };
            }
          };
          
          // Process deletions with throttle handling
          const results = await batchWithThrottling(
            products,
            deleteOperation,
            {
              concurrency: Math.min(options.batchSize, 10), // Limit concurrency to avoid overwhelming the API
              delayBetweenBatches: 200,
              verbose: options.verbose
            }
          );
          
          // Handle results and errors
          const successCount = results.filter(r => !r.error && r.success).length;
          const errorCount = results.filter(r => r.error || !r.success).length;
          
          deleted += successCount;
          errors += errorCount;
          
          if (!options.verbose) {
            // Update progress on same line
            process.stdout.write(`\r  Deleted: ${deleted}/${totalProducts} products (batch ${batchNumber}, size ${options.batchSize})`);
          }
          
          // No need for additional delay as batchWithThrottling handles it
        }
        
        // Final summary
        console.log(chalk.bold('\n\n✓ Delete operation complete'));
        console.log(chalk.green(`  Products deleted: ${deleted}`));
        if (errors > 0) {
          console.log(chalk.red(`  Errors: ${errors}`));
        }
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        if (options.verbose && error.stack) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
}