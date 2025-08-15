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

function getDryRunQuery(resourceType, options) {
  let query = `
    SELECT source_gid, target_gid, handle ${resourceType === 'metaobject' ? ', aux_key as type_handle' : ''}
    FROM id_maps 
    WHERE resource_type = '${resourceType}' AND target_gid IS NOT NULL
  `;
  
  if (resourceType === 'metaobject' && options.type) {
    query += ` AND aux_key LIKE '${options.type}:%'`;
  }
  
  if (options.limit) {
    query += ` LIMIT ${options.limit}`;
  }
  
  return query;
}

function displayDryRunResults(items, resourceType, options) {
  console.log(chalk.cyan(`\nWould delete ${items.length} ${resourceType}s:`));
  
  if (resourceType === 'metaobject') {
    const typeGroups = {};
    items.forEach(item => {
      const [type] = item.type_handle ? item.type_handle.split(':') : ['unknown'];
      if (!typeGroups[type]) {
        typeGroups[type] = [];
      }
      typeGroups[type].push(item.type_handle);
    });
    
    Object.entries(typeGroups).forEach(([type, handles]) => {
      console.log(chalk.gray(`  ${type}: ${handles.length} metaobjects`));
      if (options.verbose) {
        handles.forEach(h => console.log(chalk.gray(`    - ${h}`)));
      }
    });
  } else {
    items.forEach(item => {
      const displayName = item.handle || item.target_gid;
      console.log(chalk.gray(`  - ${displayName}`));
    });
  }
}

function handleCommandError(error, options) {
  console.error(chalk.red('Error:'), error.message);
  if (options.verbose && error.stack) {
    console.error(chalk.gray(error.stack));
  }
  process.exit(1);
}

function createResourceDeleteCommand(cleanupCmd, config) {
  const { name, description, deleterClass, resourceType, emoji } = config;
  
  const command = cleanupCmd
    .command(name)
    .description(description)
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Limit number of deletions', parseInt)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', `Number of ${name} to delete per batch`, parseInt, 10)
    .option('-f, --force', 'Skip confirmation prompt');
  
  if (config.typeOption) {
    command.option('--type <type>', config.typeOption);
  }
  
  command.action(async (options) => {
    try {
      const { sourceShop, targetShop } = await getShops(options);
      validateTargetShop(targetShop);
      
      console.log(chalk.bold(`\n${emoji}  Delete ${name.charAt(0).toUpperCase() + name.slice(1)}: ${sourceShop.name} → ${targetShop.name}\n`));
      
      const database = new SyncDatabase(sourceShop.name, targetShop.name);
      
      if (options.dryRun) {
        console.log(chalk.yellow(`DRY RUN MODE - No ${name} will be deleted`));
        const query = getDryRunQuery(resourceType, options);
        const items = database.db.prepare(query).all();
        displayDryRunResults(items, resourceType, options);
        database.close();
        process.exit(0);
      }
      
      if (!options.force) {
        await confirmDeletion(targetShop.name, options.limit, name);
      }
      
      const targetClient = createShopifyClient(targetShop);
      const deleter = new deleterClass(database, targetClient);
      
      const deleteOptions = {
        limit: options.limit,
        verbose: options.verbose,
        batchSize: options.batchSize
      };
      
      if (options.type) {
        deleteOptions.type = options.type;
      }
      
      const results = await deleter[`delete${name.charAt(0).toUpperCase() + name.slice(1)}`](deleteOptions);
      
      database.close();
      
      if (results.deleted === 0) {
        console.log(chalk.gray(`\nNo ${name} were deleted`));
      }
      
    } catch (error) {
      handleCommandError(error, options);
    }
  });
  
  return command;
}

export function addDeleteCommands(program) {
  const cleanupCmd = program
    .command('cleanup')
    .description('Delete synced items from target store (based on database mappings)');
  
  const resourceConfigs = [
    {
      name: 'products',
      description: 'Delete synced products from target store',
      deleterClass: ProductsDelete,
      resourceType: 'product',
      emoji: '🗑️'
    },
    {
      name: 'collections',
      description: 'Delete synced collections from target store',
      deleterClass: CollectionsDelete,
      resourceType: 'collection',
      emoji: '🗑️'
    },
    {
      name: 'files',
      description: 'Delete synced files from target store',
      deleterClass: FilesDelete,
      resourceType: 'file',
      emoji: '🗑️'
    },
    {
      name: 'metaobjects',
      description: 'Delete synced metaobjects from target store',
      deleterClass: MetaobjectsDelete,
      resourceType: 'metaobject',
      emoji: '🗑️',
      typeOption: 'Filter to specific metaobject type'
    }
  ];
  
  resourceConfigs.forEach(config => {
    createResourceDeleteCommand(cleanupCmd, config);
  });
  
  function getResourceCounts(database, options) {
    const resourceTypes = ['product', 'collection', 'metaobject', 'file'];
    const skipOptions = {
      product: options.skipProducts,
      collection: options.skipCollections,
      metaobject: options.skipMetaobjects,
      file: options.skipFiles
    };
    
    const counts = {};
    
    resourceTypes.forEach(type => {
      if (!skipOptions[type]) {
        const result = database.db.prepare(`
          SELECT COUNT(*) as count FROM id_maps 
          WHERE resource_type = ? AND target_gid IS NOT NULL
        `).get(type);
        counts[type] = result.count;
      } else {
        counts[type] = 0;
      }
    });
    
    return counts;
  }
  
  async function deleteResourcesInOrder(database, targetClient, counts, options) {
    const results = {
      files: { deleted: 0, errors: 0 },
      products: { deleted: 0, errors: 0 },
      collections: { deleted: 0, errors: 0 },
      metaobjects: { deleted: 0, errors: 0 }
    };
    
    const deletionOrder = [
      { type: 'file', name: 'files', emoji: '🖼️', deleter: FilesDelete, method: 'deleteFiles' },
      { type: 'product', name: 'products', emoji: '📦', deleter: ProductsDelete, method: 'deleteProducts' },
      { type: 'collection', name: 'collections', emoji: '📁', deleter: CollectionsDelete, method: 'deleteCollections' },
      { type: 'metaobject', name: 'metaobjects', emoji: '🔷', deleter: MetaobjectsDelete, method: 'deleteMetaobjects' }
    ];
    
    for (const { type, name, emoji, deleter: DeleterClass, method } of deletionOrder) {
      const skipOption = `skip${name.charAt(0).toUpperCase() + name.slice(1)}`;
      
      if (!options[skipOption]) {
        console.log(chalk.bold(`\n${emoji} Deleting ${name}...`));
        
        if (counts[type] > 0) {
          const deleter = new DeleterClass(database, targetClient);
          results[name] = await deleter[method]({
            verbose: options.verbose,
            batchSize: 10
          });
        } else {
          console.log(chalk.gray(`  No ${name} to delete`));
        }
      }
    }
    
    return results;
  }
  
  function displayDeleteAllSummary(results) {
    console.log(chalk.bold('\n✓ Delete all operation complete'));
    
    const resourceNames = ['files', 'products', 'collections', 'metaobjects'];
    const totalDeleted = resourceNames.reduce((sum, name) => sum + results[name].deleted, 0);
    const totalErrors = resourceNames.reduce((sum, name) => sum + results[name].errors, 0);
    
    resourceNames.forEach(name => {
      if (results[name].deleted > 0) {
        const displayName = name.charAt(0).toUpperCase() + name.slice(1);
        console.log(chalk.green(`  ${displayName} deleted: ${results[name].deleted}`));
      }
    });
    
    console.log(chalk.green(`  Total deleted: ${totalDeleted}`));
    
    if (totalErrors > 0) {
      console.log(chalk.red(`  Total errors: ${totalErrors}`));
    }
  }
  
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
        validateTargetShop(targetShop);
        
        console.log(chalk.bold(`\n🗑️  Delete All Synced Items: ${sourceShop.name} → ${targetShop.name}\n`));
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const counts = getResourceCounts(database, options);
        const totalCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
        
        if (totalCount === 0) {
          console.log(chalk.gray('No synced items found to delete'));
          database.close();
          process.exit(0);
        }
        
        console.log(chalk.cyan('Items to delete:'));
        if (counts.file > 0) console.log(chalk.gray(`  Files: ${counts.file}`));
        if (counts.product > 0) console.log(chalk.gray(`  Products: ${counts.product}`));
        if (counts.collection > 0) console.log(chalk.gray(`  Collections: ${counts.collection}`));
        if (counts.metaobject > 0) console.log(chalk.gray(`  Metaobjects: ${counts.metaobject}`));
        console.log(chalk.yellow(`  Total: ${totalCount} items`));
        
        if (options.dryRun) {
          console.log(chalk.yellow('\nDRY RUN MODE - No items will be deleted'));
          database.close();
          process.exit(0);
        }
        
        if (!options.force) {
          await confirmDeletion(targetShop.name, totalCount, 'items', true);
        }
        
        const targetClient = createShopifyClient(targetShop);
        const results = await deleteResourcesInOrder(database, targetClient, counts, options);
        
        displayDeleteAllSummary(results);
        database.close();
        
      } catch (error) {
        handleCommandError(error, options);
      }
    });
  
  async function getTargetShop(options) {
    const config = await readConfig();
    
    if (options.target) {
      const targetShop = config.shops.find(s => s.name === options.target);
      if (!targetShop) {
        console.error(chalk.red(`Target shop "${options.target}" not found`));
        process.exit(1);
      }
      return targetShop;
    }
    
    const targetShop = config.shops.find(s => s.defaultTarget);
    if (!targetShop) {
      console.error(chalk.red('No target shop specified and no default target configured'));
      console.log(chalk.gray('Use -t to specify a target shop or set defaultTarget: true in config'));
      process.exit(1);
    }
    return targetShop;
  }
  
  async function getProductCount(targetClient) {
    const countQuery = `
      query GetProductCount {
        productsCount {
          count
        }
      }
    `;
    
    const countResponse = await targetClient.request(countQuery, {});
    return countResponse.data.productsCount.count;
  }
  
  async function fetchProductBatch(targetClient, cursor, batchSize) {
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
    
    return await targetClient.request(fetchQuery, {
      variables: {
        first: batchSize,
        after: cursor
      }
    });
  }
  
  function createDeleteOperation(targetClient, options) {
    return async ({ node: product }) => {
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
        const errorMessage = deleteResponse.data.productDelete.userErrors[0].message;
        if (options.verbose) {
          console.log(chalk.red(`  ✗ Failed to delete ${product.handle}: ${errorMessage}`));
        }
        return { success: false, handle: product.handle, error: errorMessage };
      }
      
      if (options.verbose) {
        console.log(chalk.gray(`  ✓ Deleted ${product.handle}`));
      }
      return { success: true, handle: product.handle };
    };
  }
  
  program
    .command('delete')
    .description('Delete ALL products from target store (use with extreme caution)')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of products to delete per batch', parseInt, 25)
    .option('-f, --force', 'Skip confirmation prompt')
    .action(async (options) => {
      try {
        const targetShop = await getTargetShop(options);
        validateTargetShop(targetShop);
        
        console.log(chalk.bold(`\n🗑️  Delete ALL Products from ${targetShop.name}\n`));
        console.log(chalk.red.bold('⚠️  WARNING: This will delete ALL products, not just synced ones!'));
        
        const targetClient = createShopifyClient(targetShop);
        const totalProducts = await getProductCount(targetClient);
        
        if (totalProducts === 0) {
          console.log(chalk.gray('No products found in target store'));
          process.exit(0);
        }
        
        console.log(chalk.yellow(`Found ${totalProducts} products in ${targetShop.name}`));
        
        if (!options.force) {
          console.log(chalk.red.bold(`\n⚠️  This action cannot be undone!`));
          await confirmDeletion(`${targetShop.name} DELETE ALL PRODUCTS`, null, null, false);
        }
        
        console.log(chalk.cyan('\nStarting deletion...'));
        console.log(chalk.gray(`  Deleting in batches of ${options.batchSize}`));
        
        let deleted = 0;
        let errors = 0;
        let hasNextPage = true;
        let cursor = null;
        let batchNumber = 0;
        
        const deleteOperation = createDeleteOperation(targetClient, options);
        
        while (hasNextPage) {
          batchNumber++;
          
          if (options.verbose) {
            console.log(chalk.gray(`\n  Fetching batch ${batchNumber}...`));
          }
          
          try {
            const fetchResponse = await fetchProductBatch(targetClient, cursor, options.batchSize);
            const products = fetchResponse.data.products.edges;
            hasNextPage = fetchResponse.data.products.pageInfo.hasNextPage;
            
            if (products.length === 0) break;
            
            cursor = products[products.length - 1].cursor;
            
            const results = await batchWithThrottling(
              products,
              deleteOperation,
              {
                concurrency: Math.min(options.batchSize, 10),
                delayBetweenBatches: 200,
                verbose: options.verbose
              }
            );
            
            const successCount = results.filter(r => !r.error && r.success).length;
            const errorCount = results.filter(r => r.error || !r.success).length;
            
            deleted += successCount;
            errors += errorCount;
            
            if (!options.verbose) {
              process.stdout.write(`\r  Deleted: ${deleted}/${totalProducts} products (batch ${batchNumber}, size ${options.batchSize})`);
            }
            
          } catch (error) {
            console.error(chalk.red(`\n  ✗ Error fetching products: ${error.message}`));
            break;
          }
        }
        
        console.log(chalk.bold('\n\n✓ Delete operation complete'));
        console.log(chalk.green(`  Products deleted: ${deleted}`));
        if (errors > 0) {
          console.log(chalk.red(`  Errors: ${errors}`));
        }
        
      } catch (error) {
        handleCommandError(error, options);
      }
    });
}