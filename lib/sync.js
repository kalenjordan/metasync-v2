import chalk from 'chalk';
import {
  createShopifyClient,
  fetchProducts
} from './shopify.js';
import { LocationBatchResolver } from './dependencies/locationBatchResolver.js';
import { PRODUCT_SET } from './graphql/productMutations.js';

const BATCH_SIZE = 25;
const PARALLEL_MUTATIONS = 5;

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
  console.log(chalk.gray(`Processing in batches of ${BATCH_SIZE} products...\n`));
  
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
    
    const batches = chunk(allProducts, BATCH_SIZE);
    
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      console.log(chalk.bold(`Processing batch ${i + 1}/${batches.length} (${batch.length} products)...`));
      
      console.log(chalk.gray('  Resolving dependencies...'));
      const locationMap = await resolvers.location.collectDependencies(batch)
        .then(deps => resolvers.location.resolveAll(deps));
      
      console.log(chalk.gray('  Transforming products...'));
      const transformedBatch = await Promise.all(
        batch.map(product => transformProduct(product, locationMap))
      );
      
      console.log(chalk.gray('  Syncing to target shop...'));
      const batchResult = await syncBatch(targetClient, transformedBatch, verbose);
      
      result.created += batchResult.created;
      result.updated += batchResult.updated;
      result.errors += batchResult.errors;
      
      console.log(chalk.green(`  ✓ Batch complete: ${batchResult.created} created, ${batchResult.updated} updated\n`));
    }
  } catch (error) {
    console.error(chalk.red('Sync failed:'), error.message);
    throw error;
  }
  
  return result;
}

async function transformProduct(product, locationMap) {
  const metasyncTag = 'metasync';
  const existingTags = product.tags || [];
  const tagsArray = Array.isArray(existingTags) ? existingTags : existingTags.split(',').map(t => t.trim());
  
  if (!tagsArray.includes(metasyncTag)) {
    tagsArray.push(metasyncTag);
  }
  
  const transformed = {
    id: product.id?.includes('Product') ? undefined : product.id,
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
  
  const chunks = chunk(products, PARALLEL_MUTATIONS);
  
  for (const chunk of chunks) {
    const results = await Promise.all(
      chunk.map(async product => {
        try {
          const response = await client.request(PRODUCT_SET, {
            variables: { input: product }
          });
          
          if (response.data.productSet.userErrors?.length > 0) {
            if (verbose) {
              const errors = response.data.productSet.userErrors
                .map(e => e.message)
                .join(', ');
              console.error(chalk.red(`    Failed: ${product.title} - ${errors}`));
            }
            return { error: true };
          }
          
          const isNew = !product.id;
          if (verbose) {
            console.log(chalk.gray(`    ${isNew ? 'Created' : 'Updated'}: ${product.title}`));
          }
          
          return { created: isNew, updated: !isNew };
        } catch (error) {
          if (verbose) {
            console.error(chalk.red(`    Failed: ${product.title} - ${error.message}`));
          }
          return { error: true };
        }
      })
    );
    
    results.forEach(r => {
      if (r.error) result.errors++;
      else if (r.created) result.created++;
      else if (r.updated) result.updated++;
    });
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