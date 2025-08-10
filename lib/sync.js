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
  const { limit, verbose, spinner } = options;
  
  const sourceClient = createShopifyClient(sourceShop);
  const targetClient = createShopifyClient(targetShop);
  
  const result = {
    fetched: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errors: 0
  };

  try {
    let hasNextPage = true;
    let cursor = null;
    let processedCount = 0;

    while (hasNextPage && (!limit || processedCount < limit)) {
      const pageLimit = limit ? Math.min(50, limit - processedCount) : 50;
      
      if (spinner) {
        spinner.text = `Fetching products from ${sourceShop.name}... (${processedCount} processed)`;
      }

      const productsData = await fetchProducts(sourceClient, { 
        limit: pageLimit, 
        cursor,
        verbose 
      });

      const products = productsData.edges.map(edge => edge.node);
      result.fetched += products.length;

      for (const product of products) {
        if (limit && processedCount >= limit) break;
        
        try {
          await syncSingleProduct(product, targetClient, {
            verbose,
            spinner,
            targetShopName: targetShop.name
          });
          
          if (product._syncResult === 'created') {
            result.created++;
          } else if (product._syncResult === 'updated') {
            result.updated++;
          } else {
            result.skipped++;
          }
        } catch (error) {
          result.errors++;
          if (verbose) {
            console.error(chalk.red(`\nError syncing product "${product.title}": ${error.message}`));
          }
        }
        
        processedCount++;
      }

      hasNextPage = productsData.pageInfo.hasNextPage;
      cursor = productsData.pageInfo.endCursor;
    }
  } catch (error) {
    throw new Error(`Failed to fetch products: ${error.message}`);
  }

  return result;
}

async function syncSingleProduct(product, targetClient, options = {}) {
  const { verbose, spinner, targetShopName } = options;
  
  if (spinner) {
    spinner.text = `Syncing "${product.title}" to ${targetShopName}...`;
  }

  const productData = {
    title: product.title,
    handle: product.handle,
    descriptionHtml: product.descriptionHtml,
    vendor: product.vendor,
    productType: product.productType,
    tags: product.tags,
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

  if (verbose) {
    console.log(`\nProcessing: ${product.title} (${product.handle})`);
  }

  const existingProduct = await findProductByHandle(targetClient, product.handle);
  
  if (existingProduct) {
    if (verbose) {
      console.log(chalk.blue(`  Updating existing product (ID: ${existingProduct.id})`));
    }
    
    await updateProduct(targetClient, existingProduct.id, productData);
    
    if (productData.variants?.length > 0) {
      const variantsToUpdate = productData.variants.filter(v => v.id);
      if (variantsToUpdate.length > 0) {
        await updateProductVariants(targetClient, existingProduct.id, variantsToUpdate);
      }
    }
    
    product._syncResult = 'updated';
  } else {
    if (verbose) {
      console.log(chalk.green(`  Creating new product`));
    }
    
    await createProduct(targetClient, productData);
    product._syncResult = 'created';
  }
}