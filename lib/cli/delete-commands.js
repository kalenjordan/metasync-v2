import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops, getStoreColor } from './utils.js';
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
    console.error(`Cannot delete from protected shop "${targetShop.name}"`);
    console.log('Target shop is protected. Set "protected: false" in config to allow writes.');
    process.exit(1);
  }
}

async function confirmDeletion(targetShopName) {
  const coloredShopName = chalk.hex(getStoreColor(targetShopName))(targetShopName);
  console.log(`Type "${coloredShopName}" to confirm deletion:`);
  
  const readline = await import('readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  
  const answer = await new Promise(resolve => {
    rl.question('> ', resolve);
  });
  rl.close();
  
  if (answer !== targetShopName) {
    console.log('Deletion cancelled');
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
  console.log(`\nWould delete ${items.length} ${resourceType}s:`);
  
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
      console.log(`  ${type}: ${handles.length} metaobjects`);
      if (options.verbose) {
        handles.forEach(h => console.log(`    - ${h}`));
      }
    });
  } else {
    items.forEach(item => {
      const displayName = item.handle || item.target_gid;
      console.log(`  - ${displayName}`);
    });
  }
}

function handleCommandError(error, options) {
  console.error('Error:', error.message);
  if (options.verbose && error.stack) {
    console.error(error.stack);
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
      
      console.log(`\nDelete ${name.charAt(0).toUpperCase() + name.slice(1)}: ${sourceShop.name} → ${targetShop.name}\n`);
      
      const database = new SyncDatabase(sourceShop.name, targetShop.name);
      
      if (options.dryRun) {
        console.log(`DRY RUN MODE - No ${name} will be deleted`);
        const query = getDryRunQuery(resourceType, options);
        const items = database.db.prepare(query).all();
        displayDryRunResults(items, resourceType, options);
        database.close();
        process.exit(0);
      }
      
      if (!options.force || !targetShop.canDestroy) {
        if (options.force && !targetShop.canDestroy) {
          console.log('Warning: --force flag ignored. Set "canDestroy: true" in config to allow force deletion.');
        }
        await confirmDeletion(targetShop.name);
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
        console.log(`\nNo ${name} were deleted`);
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
        console.error(`Target shop "${options.target}" not found`);
        process.exit(1);
      }
      return targetShop;
    }
    
    const targetShop = config.shops.find(s => s.defaultTarget);
    if (!targetShop) {
      console.error('No target shop specified and no default target configured');
      console.log('Use -t to specify a target shop or set defaultTarget: true in config');
      process.exit(1);
    }
    return targetShop;
  }
  
  const graphqlQueries = {
    collections: {
      fetch: `
        query GetCollections($first: Int!, $after: String) {
          collections(first: $first, after: $after) {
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
        mutation DeleteCollection($input: CollectionDeleteInput!) {
          collectionDelete(input: $input) {
            deletedCollectionId
            userErrors {
              field
              message
            }
          }
        }
      `
    },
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
    },
    metaobjects: {
      fetch: `
        query GetMetaobjects($type: String!, $first: Int!, $after: String) {
          metaobjects(type: $type, first: $first, after: $after) {
            edges {
              node {
                id
                handle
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
        mutation DeleteMetaobject($id: ID!) {
          metaobjectDelete(id: $id) {
            deletedId
            userErrors {
              field
              message
            }
          }
        }
      `
    },
    files: {
      fetch: `
        query GetFiles($first: Int!, $after: String) {
          files(first: $first, after: $after) {
            edges {
              node {
                id
                alt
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
        mutation DeleteFiles($fileIds: [ID!]!) {
          fileDelete(fileIds: $fileIds) {
            deletedFileIds
            userErrors {
              field
              message
            }
          }
        }
      `
    },
    metaobjectDefinitions: {
      fetch: `
        query GetMetaobjectDefinitions($first: Int!, $after: String) {
          metaobjectDefinitions(first: $first, after: $after) {
            edges {
              node {
                id
                type
                name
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
        mutation DeleteMetaobjectDefinition($id: ID!) {
          metaobjectDefinitionDelete(id: $id) {
            deletedId
            userErrors {
              field
              message
            }
          }
        }
      `
    },
    metafieldDefinitions: {
      fetch: `
        query GetMetafieldDefinitions($ownerType: MetafieldOwnerType!, $first: Int!, $after: String) {
          metafieldDefinitions(ownerType: $ownerType, first: $first, after: $after) {
            edges {
              node {
                id
                namespace
                key
                ownerType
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
        mutation DeleteMetafieldDefinition($id: ID!) {
          metafieldDefinitionDelete(id: $id) {
            deletedDefinitionId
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
    
    if (resourceType === 'metaobjects') {
      // First get all metaobject types
      const typesQuery = `
        query GetMetaobjectDefinitions {
          metaobjectDefinitions(first: 250) {
            edges {
              node {
                type
              }
            }
          }
        }
      `;
      
      const typesResult = await targetClient.request(typesQuery, {});
      const types = typesResult.data.metaobjectDefinitions.edges.map(e => e.node.type);
      
      let count = 0;
      for (const type of types) {
        let hasNextPage = true;
        let cursor = null;
        
        while (hasNextPage) {
          const response = await targetClient.request(graphqlQueries.metaobjects.fetch, {
            variables: { type, first: 250, after: cursor }
          });
          
          const edges = response.data.metaobjects.edges;
          count += edges.length;
          hasNextPage = response.data.metaobjects.pageInfo.hasNextPage;
          cursor = response.data.metaobjects.pageInfo.endCursor;
        }
      }
      
      return count;
    }
    
    // For other resources without count API, paginate to count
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
      collections: { field: 'collectionDelete', key: 'deletedCollectionId' },
      products: { field: 'productDelete', key: 'deletedProductId' },
      pages: { field: 'pageDelete', key: 'deletedPageId' },
      menus: { field: 'menuDelete', key: 'deletedMenuId' },
      metaobjects: { field: 'metaobjectDelete', key: 'deletedId' },
      files: { field: 'fileDelete', key: 'deletedFileIds' },
      metaobjectDefinitions: { field: 'metaobjectDefinitionDelete', key: 'deletedId' },
      metafieldDefinitions: { field: 'metafieldDefinitionDelete', key: 'deletedDefinitionId' }
    };
    
    const config = mutationConfigs[resourceType];
    const query = graphqlQueries[resourceType].delete;
    
    return async ({ node: resource }) => {
      // Files use batch deletion, so handle differently
      if (resourceType === 'files') {
        const deleteResponse = await targetClient.request(query, {
          variables: { fileIds: [resource.id] }
        });
        
        const result = deleteResponse.data[config.field];
        const deletedIds = result.deletedFileIds || [];
        
        if (result.userErrors?.length > 0) {
          const errorMessage = result.userErrors[0].message;
          if (options.verbose) {
            console.log(`  ✗ Failed to delete file ${resource.id}: ${errorMessage}`);
          }
          return { success: false, handle: resource.id, error: errorMessage };
        }
        
        if (deletedIds.includes(resource.id)) {
          if (options.verbose) {
            console.log(`  ✓ Deleted file ${resource.id}`);
          }
          return { success: true, handle: resource.id };
        }
        
        return { success: false, handle: resource.id, error: 'File not deleted' };
      }
      
      // Standard deletion for other resources
      // Collections use a different input format
      const variables = resourceType === 'collections'
        ? { input: { id: resource.id } }
        : { id: resource.id };

      const deleteResponse = await targetClient.request(query, {
        variables
      });

      const result = deleteResponse.data[config.field];

      if (result.userErrors?.length > 0) {
        const errorMessage = result.userErrors.map(e => e.message).join('; ');
        
        // Special handling for menu deletion errors
        if (resourceType === 'menus' && errorMessage === "Default menu cannot be deleted.") {
          if (options.verbose) {
            console.log(`  ✗ Skipped ${resource.handle || resource.id}: ${errorMessage}`);
          }
          return { success: false, handle: resource.handle || resource.id, error: errorMessage, skipped: true };
        }
        
        if (options.verbose) {
          console.log(`  ✗ Failed to delete ${resource.handle || resource.id}: ${errorMessage}`);
        }
        return { success: false, handle: resource.handle || resource.id, error: errorMessage };
      }
      
      if (options.verbose) {
        console.log(`  ✓ Deleted ${resource.handle || resource.id}`);
      }
      return { success: true, handle: resource.handle || resource.id };
    };
  }
  
  // Generic resource deletion handler
  async function deleteResourcesPaginated(targetClient, resourceType, options, customLogic = null) {
    let deleted = 0;
    let errors = 0;
    let hasNextPage = true;
    let cursor = null;
    let batchNumber = 0;
    
    const deleteOperation = createDeleteOperation(targetClient, resourceType, options);
    const useThrottling = resourceType === 'products';
    
    while (hasNextPage && (!options.limit || deleted < options.limit)) {
      batchNumber++;
      
      if (options.verbose) {
        console.log(`\n  Fetching batch ${batchNumber}...`);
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
        
        // Filter resources to respect limit
        let resourcesToProcess = resources;
        if (options.limit && deleted + resources.length > options.limit) {
          resourcesToProcess = resources.slice(0, options.limit - deleted);
        }
        
        const result = useThrottling
          ? await processResourcesWithThrottling(resourcesToProcess, deleteOperation, options)
          : await processResourcesSequentially(resourcesToProcess, deleteOperation, options, resourceType);
          
        deleted += result.deleted;
        errors += result.errors;
        
        if (!options.verbose) {
          const displayText = useThrottling 
            ? `  Deleted: ${deleted} ${resourceType} (batch ${batchNumber}, size ${options.batchSize})`
            : `  Deleted: ${deleted} ${resourceType}`;
          process.stdout.write(`\r${displayText}`);
        }
        
      } catch (error) {
        console.error(`\n  ✗ Error fetching ${resourceType}: ${error.message}`);
        break;
      }
    }
    
    return { deleted, errors };
  }
  
  async function processResourcesWithThrottling(resources, deleteOperation, options) {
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
      throw new Error(`Failed to delete resource ${firstError.handle}: ${firstError.error}`);
    }
    
    return { deleted: successCount, errors: 0 };
  }
  
  async function processResourcesSequentially(resources, deleteOperation, options, resourceType) {
    let deleted = 0;
    let errors = 0;
    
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
          throw new Error(`Error deleting ${resourceType.slice(0, -1)} ${edge.node.handle || edge.node.id}: ${error.message}`);
        }
      }
    }
    
    return { deleted, errors };
  }
  
  async function deleteAllMetaobjects(targetClient, options) {
    let deleted = 0;
    let errors = 0;

    // Get all metaobject types
    const typesQuery = `
      query GetMetaobjectDefinitions {
        metaobjectDefinitions(first: 250) {
          edges {
            node {
              type
            }
          }
        }
      }
    `;

    const typesResult = await targetClient.request(typesQuery, {});
    const types = typesResult.data.metaobjectDefinitions.edges.map(e => e.node.type);

    const deleteOperation = createDeleteOperation(targetClient, 'metaobjects', options);

    for (const type of types) {
      let hasNextPage = true;
      let cursor = null;
      let batchNumber = 0;

      while (hasNextPage && (!options.limit || deleted < options.limit)) {
        batchNumber++;

        if (options.verbose) {
          console.log(`\n  Fetching ${type} batch ${batchNumber}...`);
        }

        try {
          const fetchResponse = await targetClient.request(graphqlQueries.metaobjects.fetch, {
            variables: { type, first: options.batchSize, after: cursor }
          });

          const resources = fetchResponse.data.metaobjects.edges;
          hasNextPage = fetchResponse.data.metaobjects.pageInfo.hasNextPage;
          cursor = fetchResponse.data.metaobjects.pageInfo.endCursor;

          if (resources.length === 0) break;

          // Filter resources to respect limit
          let resourcesToProcess = resources;
          if (options.limit && deleted + resources.length > options.limit) {
            resourcesToProcess = resources.slice(0, options.limit - deleted);
          }

          // Sequential processing for metaobjects
          for (const edge of resourcesToProcess) {
            try {
              const result = await deleteOperation(edge);
              if (result.success) {
                deleted++;
              } else if (!result.skipped) {
                errors++;
              }
            } catch (error) {
              errors++;
              if (options.verbose) {
                console.log(`  ✗ Error deleting metaobject ${edge.node.handle}: ${error.message}`);
              }
            }
          }

          if (!options.verbose) {
            process.stdout.write(`\r  Deleted: ${deleted} metaobjects`);
          }

        } catch (error) {
          console.error(`\n  ✗ Error fetching ${type}: ${error.message}`);
          break;
        }
      }
    }

    return { deleted, errors };
  }

  async function deleteAllMetafieldDefinitions(targetClient, options) {
    let deleted = 0;
    let errors = 0;
    let typesChecked = 0;

    // List of owner types to check for metafield definitions
    // Ordered by most common usage to minimize API calls
    const ownerTypes = [
      'PRODUCT', 'PRODUCTVARIANT', 'COLLECTION', 'SHOP', 'CUSTOMER',
      'PAGE', 'ARTICLE', 'BLOG', 'ORDER', 'LOCATION'
    ];

    const deleteOperation = createDeleteOperation(targetClient, 'metafieldDefinitions', options);

    if (!options.verbose) {
      process.stdout.write(`\r  Checking ${ownerTypes.length} owner types for metafield definitions...`);
    }

    for (const ownerType of ownerTypes) {
      typesChecked++;
      let hasNextPage = true;
      let cursor = null;
      let batchNumber = 0;
      let foundInType = false;

      while (hasNextPage && (!options.limit || deleted < options.limit)) {
        batchNumber++;

        if (options.verbose) {
          console.log(`\n  Fetching ${ownerType} metafield definitions batch ${batchNumber}...`);
        } else if (!foundInType) {
          process.stdout.write(`\r  Checking owner types (${typesChecked}/${ownerTypes.length}): ${ownerType}...`);
        }

        try {
          const fetchResponse = await targetClient.request(graphqlQueries.metafieldDefinitions.fetch, {
            variables: { ownerType, first: options.batchSize, after: cursor }
          });

          const resources = fetchResponse.data.metafieldDefinitions.edges;
          hasNextPage = fetchResponse.data.metafieldDefinitions.pageInfo.hasNextPage;
          cursor = fetchResponse.data.metafieldDefinitions.pageInfo.endCursor;

          if (resources.length === 0) {
            hasNextPage = false;
            continue;
          }

          foundInType = true;

          // Filter resources to respect limit
          let resourcesToProcess = resources;
          if (options.limit && deleted + resources.length > options.limit) {
            resourcesToProcess = resources.slice(0, options.limit - deleted);
          }

          // Sequential processing for metafield definitions
          for (const edge of resourcesToProcess) {
            const fieldName = `${edge.node.namespace}.${edge.node.key}`;
            try {
              const result = await deleteOperation(edge);
              if (result.success) {
                deleted++;
                if (options.verbose) {
                  console.log(`  ✓ Deleted ${ownerType} metafield: ${fieldName}`);
                }
              } else if (!result.skipped) {
                errors++;
                const errorMsg = result.error || 'Unknown error';
                console.log(`  ✗ Cannot delete ${ownerType} metafield "${fieldName}": ${errorMsg}`);
              }
            } catch (error) {
              errors++;
              // Extract the actual error message, removing prefixes
              let errorMsg = error.message;
              if (errorMsg.includes('validation errors:')) {
                errorMsg = errorMsg.split('validation errors:')[1].trim();
              }
              console.log(`  ✗ Cannot delete ${ownerType} metafield "${fieldName}": ${errorMsg}`);
            }
          }

          if (!options.verbose) {
            process.stdout.write(`\r  Deleted: ${deleted} metafield definitions`);
          }

        } catch (error) {
          // Some owner types might not be available in certain API versions
          if (error.message.includes('Invalid value') ||
              error.message.includes('not supported') ||
              error.message.includes('was provided invalid value')) {
            if (options.verbose) {
              console.log(`  Skipping ${ownerType} (not supported in this API version)`);
            }
          } else {
            console.error(`\n  ✗ Error fetching ${ownerType} definitions: ${error.message}`);
          }
        }
      }
    }

    return { deleted, errors };
  }

  async function deleteAllResources(targetClient, resourceType, options) {
    if (resourceType === 'metaobjects') {
      return await deleteAllMetaobjects(targetClient, options);
    }
    if (resourceType === 'metafieldDefinitions') {
      return await deleteAllMetafieldDefinitions(targetClient, options);
    }
    if (resourceType === 'metaobjectDefinitions') {
      return await deleteResourcesPaginated(targetClient, resourceType, options);
    }

    return await deleteResourcesPaginated(targetClient, resourceType, options);
  }
  
  // Resource-specific handlers with their unique configurations
  const resourceHandlers = {
    products: { useThrottling: true, handler: deleteAllResources },
    pages: { useThrottling: false, handler: deleteAllResources },
    menus: { useThrottling: false, handler: deleteAllResources },
    metaobjects: { useThrottling: false, handler: deleteAllMetaobjects },
    files: { useThrottling: false, handler: deleteAllResources }
  };
  
  // Convenience wrappers for specific resource types
  async function deleteAllProducts(targetClient, options) {
    return await deleteAllResources(targetClient, 'products', options);
  }
  
  async function deleteAllPages(targetClient, options) {
    return await deleteAllResources(targetClient, 'pages', options);
  }
  
  async function deleteAllMenus(targetClient, options) {
    return await deleteAllResources(targetClient, 'menus', options);
  }
  
  program
    .command('delete')
    .description('Delete ALL products, collections, pages, menus, metaobjects, files, and definitions from target store (use with extreme caution)')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-v, --verbose', 'Show detailed output', false)
    .option('-b, --batch-size <number>', 'Number of items to delete per batch', parseInt, 25)
    .option('-l, --limit <number>', 'Limit number of items to delete', parseInt)
    .option('-f, --force', 'Skip confirmation prompt')
    .option('--products', 'Delete only products')
    .option('--menus', 'Delete only menus')
    .action(async (options) => {
      try {
        const targetShop = await getTargetShop(options);
        validateTargetShop(targetShop);

        const coloredTargetName = chalk.hex(getStoreColor(targetShop.name))(targetShop.name);
        const targetClient = createShopifyClient(targetShop);

        if (options.products) {
          const limitText = options.limit ? ` (up to ${options.limit})` : ' ALL';
          console.log(`\nDelete${limitText} Products from ${coloredTargetName}\n`);
          console.log(`This will delete${limitText.toLowerCase()} products, not just synced ones!`);
        } else if (options.menus) {
          const limitText = options.limit ? ` (up to ${options.limit})` : ' ALL';
          console.log(`\nDelete${limitText} Menus from ${coloredTargetName}\n`);
          console.log(`This will delete${limitText.toLowerCase()} menus, not just synced ones!`);
        } else {
          const limitText = options.limit ? ` (up to ${options.limit} items)` : ' ALL';
          console.log(`\nDelete${limitText} Data and Definitions from ${coloredTargetName}\n`);
          console.log(`This will delete${limitText.toLowerCase()} products, collections, pages, menus, metaobjects, files,`);
          console.log(`metaobject definitions, and metafield definitions, not just synced ones!`);
        }

        if (!options.force || !targetShop.canDestroy) {
          if (options.force && !targetShop.canDestroy) {
            console.log('Warning: --force flag ignored. Set "canDestroy: true" in config to allow force deletion.');
          }
          console.log('\nThis action cannot be undone!');
          await confirmDeletion(targetShop.name);
        }

        console.log('\nStarting deletion...');
        console.log(`  Deleting in batches of ${options.batchSize}`);

        let totalDeleted = 0;
        let totalErrors = 0;

        if (options.products) {
          // Delete only products
          console.log(`\nDeleting products...`);
          const result = await deleteAllResources(targetClient, 'products', options);
          totalDeleted += result.deleted;
          totalErrors += result.errors;
          console.log(`  Products deleted: ${result.deleted}`);
          if (result.errors > 0) {
            console.log(`  Product deletion errors: ${result.errors}`);
          }
        } else if (options.menus) {
          // Delete only menus
          console.log(`\nDeleting menus...`);
          const result = await deleteAllResources(targetClient, 'menus', options);
          totalDeleted += result.deleted;
          totalErrors += result.errors;
          console.log(`  Menus deleted: ${result.deleted}`);
          if (result.errors > 0) {
            console.log(`  Menu deletion errors: ${result.errors} (default menus cannot be deleted)`);
          }
        } else {
          // Delete all resources - data first, then definitions
          const dataTypes = ['products', 'collections', 'pages', 'menus', 'metaobjects', 'files'];
          const definitionTypes = ['metaobjectDefinitions', 'metafieldDefinitions'];

          // Delete data first
          console.log('\nPhase 1: Deleting data...');
          for (const name of dataTypes) {
            console.log(`\nDeleting ${name}...`);
            const result = await deleteAllResources(targetClient, name, options);
            totalDeleted += result.deleted;
            totalErrors += result.errors;
            console.log(`  ${name.charAt(0).toUpperCase() + name.slice(1)} deleted: ${result.deleted}`);
            if (result.errors > 0) {
              console.log(`  ${name.charAt(0).toUpperCase() + name.slice(1)} deletion errors: ${result.errors} (some ${name} may not be deletable)`);
            }
          }

          // Delete definitions after data
          console.log('\nPhase 2: Deleting definitions...');
          for (const name of definitionTypes) {
            const displayName = name === 'metaobjectDefinitions' ? 'metaobject definitions' : 'metafield definitions';
            console.log(`\nDeleting ${displayName}...`);
            const result = await deleteAllResources(targetClient, name, options);
            totalDeleted += result.deleted;
            totalErrors += result.errors;
            console.log(`  ${displayName.charAt(0).toUpperCase() + displayName.slice(1)} deleted: ${result.deleted}`);
            if (result.errors > 0) {
              console.log(`  ${displayName.charAt(0).toUpperCase() + displayName.slice(1)} deletion errors: ${result.errors} (some definitions may be in use)`);
            }
          }
        }

        console.log('\n✓ Delete operation complete');
        console.log(`  Total items deleted: ${totalDeleted}`);
        if (totalErrors > 0) {
          console.log(`  Total errors: ${totalErrors}`);
        }

      } catch (error) {
        handleCommandError(error, options);
      }
    });
}