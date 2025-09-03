import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { readConfig } from '../config.js';
import { CollectionsDelete } from '../delete/collections.js';
import { MetaobjectsDelete } from '../delete/metaobjects.js';
import { ProductsDelete } from '../delete/products.js';
import { FilesDelete } from '../delete/files.js';
import { PagesDelete } from '../delete/pages.js';
import { MenusDelete } from '../delete/menus.js';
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
  
  const graphqlQueries = {
    products: {
      count: `query GetProductCount { productsCount { count } }`,
      fetch: `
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
      `,
      delete: `
        mutation DeleteProduct($id: ID!) {
          productDelete(input: { id: $id }, synchronous: false) {
            deletedProductId
            userErrors {
              field
              message
            }
          }
        }
      `
    },
    pages: {
      fetch: `
        query GetPages($first: Int!, $after: String) {
          pages(first: $first, after: $after) {
            edges {
              node {
                id
                handle
                title
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `,
      delete: `
        mutation DeletePage($id: ID!) {
          pageDelete(id: $id) {
            deletedPageId
            userErrors {
              field
              message
            }
          }
        }
      `
    },
    menus: {
      fetch: `
        query GetMenus($first: Int!, $after: String) {
          menus(first: $first, after: $after) {
            edges {
              node {
                id
                handle
                title
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `,
      delete: `
        mutation DeleteMenu($id: ID!) {
          menuDelete(id: $id) {
            deletedMenuId
            userErrors {
              field
              message
            }
          }
        }
      `
    }
  };
  
  async function getResourceCount(targetClient, resourceType) {
    if (resourceType === 'products') {
      const response = await targetClient.request(graphqlQueries.products.count, {});
      return response.data.productsCount.count;
    }
    
    // For resources without count API, paginate to count
    const query = graphqlQueries[resourceType].fetch;
    let count = 0;
    let hasNextPage = true;
    let cursor = null;
    
    while (hasNextPage) {
      const response = await targetClient.request(query, {
        variables: { first: 250, after: cursor }
      });
      
      const edges = response.data[resourceType].edges;
      count += edges.length;
      hasNextPage = response.data[resourceType].pageInfo.hasNextPage;
      cursor = response.data[resourceType].pageInfo.endCursor;
    }
    
    return count;
  }
  
  async function fetchResourceBatch(targetClient, resourceType, cursor, batchSize) {
    const query = graphqlQueries[resourceType].fetch;
    return await targetClient.request(query, {
      variables: { first: batchSize, after: cursor }
    });
  }
  
  function createDeleteOperation(targetClient, resourceType, options) {
    const mutationConfigs = {
      products: { field: 'productDelete', key: 'deletedProductId' },
      pages: { field: 'pageDelete', key: 'deletedPageId' },
      menus: { field: 'menuDelete', key: 'deletedMenuId' }
    };
    
    const config = mutationConfigs[resourceType];
    const query = graphqlQueries[resourceType].delete;
    
    return async ({ node: resource }) => {
      const deleteResponse = await targetClient.request(query, {
        variables: { id: resource.id }
      });
      
      const result = deleteResponse.data[config.field];
      
      if (result.userErrors?.length > 0) {
        const errorMessage = result.userErrors[0].message;
        
        // Special handling for menu deletion errors
        if (resourceType === 'menus' && errorMessage === "Default menu cannot be deleted.") {
          if (options.verbose) {
            console.log(chalk.gray(`  ✗ Skipped ${resource.handle}: ${errorMessage}`));
          }
          return { success: false, handle: resource.handle, error: errorMessage, skipped: true };
        }
        
        if (options.verbose) {
          console.log(chalk.red(`  ✗ Failed to delete ${resource.handle}: ${errorMessage}`));
        }
        return { success: false, handle: resource.handle, error: errorMessage };
      }
      
      if (options.verbose) {
        console.log(chalk.gray(`  ✓ Deleted ${resource.handle}`));
      }
      return { success: true, handle: resource.handle };
    };
  }
  
  async function deleteAllResources(targetClient, resourceType, options, totalCount) {
    let deleted = 0;
    let errors = 0;
    let hasNextPage = true;
    let cursor = null;
    let batchNumber = 0;
    
    const deleteOperation = createDeleteOperation(targetClient, resourceType, options);
    const useThrottling = resourceType === 'products';
    
    while (hasNextPage) {
      batchNumber++;
      
      if (options.verbose) {
        console.log(chalk.gray(`\n  Fetching batch ${batchNumber}...`));
      }
      
      try {
        const fetchResponse = await fetchResourceBatch(targetClient, resourceType, cursor, options.batchSize);
        const resources = fetchResponse.data[resourceType].edges;
        hasNextPage = fetchResponse.data[resourceType].pageInfo.hasNextPage;
        
        if (resources.length === 0) break;
        
        // Update cursor (products use cursor from edge, others use pageInfo.endCursor)
        cursor = resourceType === 'products' 
          ? resources[resources.length - 1].cursor
          : fetchResponse.data[resourceType].pageInfo.endCursor;
        
        if (useThrottling) {
          const results = await batchWithThrottling(
            resources,
            deleteOperation,
            {
              concurrency: Math.min(options.batchSize, 10),
              delayBetweenBatches: 200,
              verbose: options.verbose
            }
          );
          
          const successCount = results.filter(r => r.success).length;
          const errorResults = results.filter(r => !r.success && !r.skipped);
          
          if (errorResults.length > 0) {
            const firstError = errorResults[0];
            throw new Error(`Failed to delete ${resourceType.slice(0, -1)} ${firstError.handle}: ${firstError.error}`);
          }
          
          deleted += successCount;
        } else {
          // Sequential processing for pages and menus
          for (const edge of resources) {
            try {
              const result = await deleteOperation(edge);
              if (result.success) {
                deleted++;
              } else if (!result.skipped) {
                errors++;
                if (!result.error?.includes("Default menu cannot be deleted.")) {
                  throw new Error(`Failed to delete ${resourceType.slice(0, -1)} ${result.handle}: ${result.error}`);
                }
              }
            } catch (error) {
              errors++;
              if (!error.message.includes("Default menu cannot be deleted.")) {
                throw new Error(`Error deleting ${resourceType.slice(0, -1)} ${edge.node.handle}: ${error.message}`);
              }
            }
          }
        }
        
        if (!options.verbose) {
          const displayText = useThrottling 
            ? `  Deleted: ${deleted}/${totalCount} ${resourceType} (batch ${batchNumber}, size ${options.batchSize})`
            : `  Deleted: ${deleted}/${totalCount} ${resourceType}`;
          process.stdout.write(`\r${displayText}`);
        }
        
      } catch (error) {
        console.error(chalk.red(`\n  ✗ Error fetching ${resourceType}: ${error.message}`));
        break;
      }
    }
    
    return { deleted, errors };
  }
  
  // Convenience wrappers for specific resource types
  async function deleteAllProducts(targetClient, options, totalCount) {
    return await deleteAllResources(targetClient, 'products', options, totalCount);
  }
  
  async function deleteAllPages(targetClient, options, totalCount) {
    return await deleteAllResources(targetClient, 'pages', options, totalCount);
  }
  
  async function deleteAllMenus(targetClient, options, totalCount) {
    return await deleteAllResources(targetClient, 'menus', options, totalCount);
  }
  
  program
    .command('delete')
    .description('Delete ALL products, pages, and menus from target store (use with extreme caution)')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of items to delete per batch', parseInt, 25)
    .option('-f, --force', 'Skip confirmation prompt')
    .action(async (options) => {
      try {
        const targetShop = await getTargetShop(options);
        validateTargetShop(targetShop);
        
        console.log(chalk.bold(`\n🗑️  Delete ALL Products, Pages, and Menus from ${targetShop.name}\n`));
        console.log(chalk.red.bold(`⚠️  WARNING: This will delete ALL products, pages, and menus, not just synced ones!`));
        
        const targetClient = createShopifyClient(targetShop);
        
        // Get counts for all resource types
        const productCount = await getResourceCount(targetClient, 'products');
        const pageCount = await getResourceCount(targetClient, 'pages');
        const menuCount = await getResourceCount(targetClient, 'menus');
        const totalCount = productCount + pageCount + menuCount;
        
        if (totalCount === 0) {
          console.log(chalk.gray('No products, pages, or menus found in target store'));
          process.exit(0);
        }
        
        console.log(chalk.yellow(`Found ${productCount} products in ${targetShop.name}`));
        console.log(chalk.yellow(`Found ${pageCount} pages in ${targetShop.name}`));
        console.log(chalk.yellow(`Found ${menuCount} menus in ${targetShop.name}`));
        console.log(chalk.yellow(`Total: ${totalCount} items`));
        
        if (!options.force) {
          console.log(chalk.red.bold(`\n⚠️  This action cannot be undone!`));
          await confirmDeletion(`${targetShop.name} DELETE ALL PRODUCTS, PAGES, AND MENUS`, null, null, false);
        }
        
        console.log(chalk.cyan('\nStarting deletion...'));
        console.log(chalk.gray(`  Deleting in batches of ${options.batchSize}`));
        
        const resourceTypes = [
          { name: 'products', emoji: '📦', count: productCount },
          { name: 'pages', emoji: '📄', count: pageCount },
          { name: 'menus', emoji: '📱', count: menuCount }
        ];
        
        let totalDeleted = 0;
        let totalErrors = 0;
        
        for (const { name, emoji, count } of resourceTypes) {
          if (count > 0) {
            console.log(chalk.bold(`\n${emoji} Deleting ${name}...`));
            const result = await deleteAllResources(targetClient, name, options, count);
            totalDeleted += result.deleted;
            totalErrors += result.errors;
            console.log(chalk.green(`  ${name.charAt(0).toUpperCase() + name.slice(1)} deleted: ${result.deleted}`));
            if (result.errors > 0) {
              console.log(chalk.yellow(`  ${name.charAt(0).toUpperCase() + name.slice(1)} deletion errors: ${result.errors} (some ${name} may not be deletable)`));
            }
          } else {
            console.log(chalk.gray(`\n${emoji} No ${name} to delete`));
          }
        }
        
        console.log(chalk.bold('\n✓ Delete operation complete'));
        console.log(chalk.green(`  Total items deleted: ${totalDeleted}`));
        if (totalErrors > 0) {
          console.log(chalk.yellow(`  Total errors: ${totalErrors}`));
        }
        
      } catch (error) {
        handleCommandError(error, options);
      }
    });
}