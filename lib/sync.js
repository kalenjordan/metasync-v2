import chalk from 'chalk';
import {
  createShopifyClient,
  fetchProducts,
  findProductByHandle,
  createProduct,
  updateProduct,
  updateProductVariants
} from './shopify.js';

export async function syncProducts(sourceShop, targetShop, options = {}) {
  const { limit, verbose } = options;

  const sourceClient = createShopifyClient(sourceShop);
  const targetClient = createShopifyClient(targetShop);

  const result = {
    fetched: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errors: 0
  };

  console.log(chalk.bold(`\nStarting sync: ${sourceShop.name} → ${targetShop.name}\n`));

  try {
    let hasNextPage = true;
    let cursor = null;
    let processedCount = 0;

    while (hasNextPage && (!limit || processedCount < limit)) {
      const pageLimit = limit ? Math.min(50, limit - processedCount) : 50;

      console.log(chalk.gray(`Fetching batch (up to ${pageLimit} products)...`));

      const productsData = await fetchProducts(sourceClient, {
        limit: pageLimit,
        cursor,
        verbose
      });

      const products = productsData.edges.map(edge => edge.node);
      result.fetched += products.length;

      if (products.length === 0) break;

      console.log(chalk.gray(`Processing ${products.length} products...\n`));

      for (const product of products) {
        if (limit && processedCount >= limit) break;

        try {
          const syncResult = await syncSingleProduct(product, targetClient, {
            verbose,
            targetShopName: targetShop.name
          });

          if (syncResult === 'created') {
            result.created++;
            console.log(chalk.green('  ✓'), `Created: ${product.title}`);
          } else if (syncResult === 'updated') {
            result.updated++;
            console.log(chalk.blue('  ↻'), `Updated: ${product.title}`);
          } else {
            result.skipped++;
            if (verbose) {
              console.log(chalk.yellow('  -'), `Skipped: ${product.title}`);
            }
          }
        } catch (error) {
          // console.log(error);
          result.errors++;
          // Get the meaningful part of the error message
          const errorLines = error.message.split('\n').filter(line => line.trim());
          const errorMsg = errorLines.length > 1 ? errorLines[1] : errorLines[0] || 'Unknown error';

          console.log(chalk.red('  ✗'), `Failed: ${product.title}`);
          console.log(chalk.red(`     Error: ${errorMsg}`));

          if (verbose && errorLines.length > 2) {
            // Show additional error details in verbose mode
            console.log(chalk.red(`     ${errorLines.slice(2).join('\n     ')}`));
          }
        }

        processedCount++;
      }

      hasNextPage = productsData.pageInfo.hasNextPage;
      cursor = productsData.pageInfo.endCursor;

      if (hasNextPage && (!limit || processedCount < limit)) {
        console.log(); // Add spacing between batches
      }
    }
  } catch (error) {
    throw new Error(`Failed to fetch products: ${error.message}`);
  }

  return result;
}

async function syncSingleProduct(product, targetClient, options = {}) {
  const { verbose, targetShopName } = options;

  // Add metasync tag to track synced products
  const metasyncTag = 'metasync';
  const existingTags = product.tags || [];
  const tagsArray = Array.isArray(existingTags) ? existingTags : existingTags.split(',').map(t => t.trim());

  if (!tagsArray.includes(metasyncTag)) {
    tagsArray.push(metasyncTag);
  }

  const productData = {
    title: product.title,
    handle: product.handle,
    descriptionHtml: product.descriptionHtml,
    vendor: product.vendor,
    productType: product.productType,
    tags: tagsArray,
    status: product.status,
    options: product.options,
    seo: product.seo
  };

  if (product.variants?.edges?.length > 0) {
    productData.variants = product.variants.edges.map(edge => edge.node);
  }

  if (product.images?.edges?.length > 0) {
    productData.images = product.images.edges.map(edge => edge.node);
  }

  const existingProduct = await findProductByHandle(targetClient, product.handle);

  if (existingProduct) {
    await updateProduct(targetClient, existingProduct.id, productData);

    // Note: Variant syncing for existing products would require matching variants by SKU
    // and updating them individually. For now, we just update the product info.

    return 'updated';
  } else {
    await createProduct(targetClient, productData);
    return 'created';
  }
}
