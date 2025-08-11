import chalk from 'chalk';
import {
  createShopifyClient,
  fetchProducts
} from './shopify.js';
import { LocationBatchResolver } from './dependencies/locationBatchResolver.js';
import { generateBatchProductSetMutation } from './graphql/productMutations.js';
import { GET_PRODUCTS_BY_HANDLES } from './graphql/productQueries.js';

const BATCH_SIZE = 10; // Number of products to send in a single GraphQL request

// Shared throttle state
let throttleUntil = null;

async function lookupProductsByHandles(client, handles) {
  if (!handles || handles.length === 0) {
    return new Map();
  }
  
  const query = handles.map(h => `handle:${h}`).join(' OR ');
  
  try {
    const response = await client.request(GET_PRODUCTS_BY_HANDLES, {
      variables: { handles: query }
    });
    
    const productMap = new Map();
    if (response.data?.products?.edges) {
      response.data.products.edges.forEach(edge => {
        if (edge.node?.handle) {
          productMap.set(edge.node.handle, edge.node.id);
        }
      });
    }
    
    return productMap;
  } catch (error) {
    console.warn(chalk.yellow('  Warning: Could not look up existing products:', error.message));
    return new Map();
  }
}

async function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function syncProducts(sourceShop, targetShop, options = {}) {
  const { limit, verbose } = options;
  
  const sourceClient = createShopifyClient(sourceShop);
  const targetClient = createShopifyClient(targetShop);
  
  const resolvers = {
    location: new LocationBatchResolver(sourceClient, targetClient)
  };
  
  const result = {
    fetched: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errors: 0
  };
  
  console.log(chalk.bold(`\nStarting sync: ${sourceShop.name} → ${targetShop.name}\n`));
  console.log(chalk.gray(`Processing products in batches...\n`));
  
  try {
    const allProducts = [];
    let hasNextPage = true;
    let cursor = null;
    
    while (hasNextPage && (!limit || allProducts.length < limit)) {
      const pageLimit = limit ? Math.min(50, limit - allProducts.length) : 50;
      
      console.log(chalk.gray(`Fetching up to ${pageLimit} products...`));
      
      const productsData = await fetchProducts(sourceClient, {
        limit: pageLimit,
        cursor,
        verbose
      });
      
      const products = productsData.edges.map(edge => edge.node);
      console.log(chalk.gray(`  Found ${products.length} products`));
      allProducts.push(...products);
      
      hasNextPage = productsData.pageInfo.hasNextPage;
      cursor = productsData.pageInfo.endCursor;
      
      if (!hasNextPage || (limit && allProducts.length >= limit)) {
        break;
      }
    }
    
    result.fetched = allProducts.length;
    
    if (allProducts.length === 0) {
      console.log(chalk.yellow('No products found to sync'));
      return result;
    }
    
    console.log(chalk.cyan(`Fetched ${allProducts.length} products total\n`));
    
    const batches = chunk(allProducts, 25); // Process 25 products at a time
    
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      console.log(chalk.bold(`Processing batch ${i + 1}/${batches.length} (${batch.length} products)...`));
      
      console.log(chalk.gray('  Looking up existing products...'));
      const handles = batch.map(p => p.handle).filter(Boolean);
      const existingProducts = await lookupProductsByHandles(targetClient, handles);
      
      console.log(chalk.gray('  Resolving dependencies...'));
      const locationMap = await resolvers.location.collectDependencies(batch)
        .then(deps => resolvers.location.resolveAll(deps));
      
      console.log(chalk.gray('  Transforming products...'));
      const transformedBatch = await Promise.all(
        batch.map(product => transformProduct(product, locationMap, existingProducts))
      );
      
      console.log(chalk.gray('  Syncing to target shop...'));
      const batchResult = await syncBatch(targetClient, transformedBatch, verbose);
      
      result.created += batchResult.created;
      result.updated += batchResult.updated;
      result.errors += batchResult.errors;
      
      if (batchResult.errors > 0) {
        console.log(chalk.red(`  ✗ Batch failed: ${batchResult.errors} errors encountered`));
        console.log(chalk.red('\nStopping sync due to errors'));
        break;
      }
      
      console.log(chalk.green(`  ✓ Batch complete: ${batchResult.created} created, ${batchResult.updated} updated\n`));
    }
  } catch (error) {
    console.error(chalk.red('Sync failed:'), error.message);
    throw error;
  }
  
  return result;
}

async function transformProduct(product, locationMap, existingProducts = new Map()) {
  const metasyncTag = 'metasync';
  const existingTags = product.tags || [];
  const tagsArray = Array.isArray(existingTags) ? existingTags : existingTags.split(',').map(t => t.trim());
  
  if (!tagsArray.includes(metasyncTag)) {
    tagsArray.push(metasyncTag);
  }
  
  const existingId = existingProducts.get(product.handle);
  
  const transformed = {
    id: existingId || undefined,
    title: product.title,
    handle: product.handle,
    descriptionHtml: product.descriptionHtml,
    vendor: product.vendor,
    productType: product.productType,
    tags: tagsArray,
    status: product.status || 'ACTIVE',
    seo: product.seo
  };
  
  if (product.options && product.options.length > 0) {
    transformed.productOptions = product.options.map(opt => ({
      name: opt.name,
      position: opt.position,
      values: opt.values.map(v => ({ name: v }))
    }));
  }
  
  if (product.variants?.edges?.length > 0) {
    transformed.variants = product.variants.edges.map(edge => {
      const variant = edge.node;
      const variantData = {
        sku: variant.sku,
        barcode: variant.barcode,
        price: variant.price,
        compareAtPrice: variant.compareAtPrice,
        taxable: variant.taxable,
        position: variant.position,
        inventoryPolicy: 'DENY'
      };
      
      if (variant.selectedOptions?.length > 0) {
        variantData.optionValues = variant.selectedOptions.map(opt => ({
          optionName: opt.name,
          name: opt.value
        }));
      }
      
      if (variant.inventoryItem?.inventoryLevels?.edges?.length > 0) {
        const level = variant.inventoryItem.inventoryLevels.edges[0].node;
        const quantities = level.quantities?.find(q => q.name === 'available');
        
        if (quantities && quantities.quantity > 0 && level.location) {
          const locationName = locationMap.get(level.location.name);
          if (locationName) {
            variantData.inventoryQuantities = [{
              locationId: locationName.id,
              name: "available",
              quantity: quantities.quantity
            }];
          }
        }
      }
      
      return variantData;
    });
  }
  
  if (product.images?.edges?.length > 0) {
    transformed.files = product.images.edges.slice(0, 5).map(edge => ({
      originalSource: edge.node.originalSrc,
      alt: edge.node.altText,
      contentType: 'IMAGE'
    }));
  }
  
  return transformed;
}

async function syncBatch(client, products, verbose) {
  const result = { created: 0, updated: 0, errors: 0 };
  
  // Process products in chunks using batch mutations
  const chunks = chunk(products, BATCH_SIZE);
  
  for (const chunk of chunks) {
    // Check if we need to wait due to throttling
    if (throttleUntil && Date.now() < throttleUntil) {
      const waitTime = throttleUntil - Date.now();
      console.log(chalk.yellow(`  Waiting ${Math.ceil(waitTime/1000)}s due to API rate limit...`));
      await wait(waitTime);
    }
    
    try {
      // Generate the batch mutation for this chunk size
      const mutation = generateBatchProductSetMutation(chunk.length);
      
      // Create variables object with input0, input1, etc.
      const variables = {};
      chunk.forEach((product, index) => {
        variables[`input${index}`] = product;
      });
      
      const response = await client.request(mutation, { variables });
      
      // Process results for each product
      chunk.forEach((product, index) => {
        const resultKey = `product${index}`;
        const productResult = response.data[resultKey];
        
        if (productResult.userErrors?.length > 0) {
          const errors = productResult.userErrors
            .map(e => e.message)
            .join(', ');
          console.error(chalk.red(`    Failed: ${product.title} - ${errors}`));
          result.errors++;
        } else {
          const isNew = !product.id;
          if (verbose) {
            console.log(chalk.gray(`    ${isNew ? 'Created' : 'Updated'}: ${product.title}`));
          }
          if (isNew) result.created++;
          else result.updated++;
        }
      });
      
    } catch (error) {
      // Check if it's a throttle error
      const isThrottled = 
        error.graphQLErrors?.[0]?.extensions?.code === 'THROTTLED' ||
        error.response?.errors?.[0]?.extensions?.code === 'THROTTLED' ||
        error.message?.includes('THROTTLED');
      
      if (isThrottled) {
        const errorObj = error.graphQLErrors?.[0] || error.response?.errors?.[0];
        const retryAfter = errorObj?.extensions?.retryAfter;
        const waitTime = retryAfter ? parseInt(retryAfter) * 1000 : 2000;
        
        // Set the throttle time for subsequent requests
        throttleUntil = Date.now() + waitTime;
        console.log(chalk.yellow(`  API throttled. Will wait ${waitTime}ms before retrying...`));
        
        // Wait and retry this chunk
        await wait(waitTime);
        try {
          const mutation = generateBatchProductSetMutation(chunk.length);
          const variables = {};
          chunk.forEach((product, index) => {
            variables[`input${index}`] = product;
          });
          
          const response = await client.request(mutation, { variables });
          
          // Process retry results
          chunk.forEach((product, index) => {
            const resultKey = `product${index}`;
            const productResult = response.data[resultKey];
            
            if (productResult.userErrors?.length > 0) {
              const errors = productResult.userErrors
                .map(e => e.message)
                .join(', ');
              console.error(chalk.red(`    Failed: ${product.title} - ${errors}`));
              result.errors++;
            } else {
              const isNew = !product.id;
              if (verbose) {
                console.log(chalk.gray(`    ${isNew ? 'Created' : 'Updated'}: ${product.title}`));
              }
              if (isNew) result.created++;
              else result.updated++;
            }
          });
        } catch (retryError) {
          // If retry fails, mark all products in chunk as failed
          chunk.forEach(product => {
            console.error(chalk.red(`    Failed: ${product.title} - ${retryError.message}`));
            result.errors++;
          });
        }
      } else {
        // Non-throttle error, mark all products in chunk as failed
        chunk.forEach(product => {
          console.error(chalk.red(`    Failed: ${product.title} - ${error.message}`));
          result.errors++;
        });
      }
    }
  }
  
  return result;
}

function chunk(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}