import chalk from 'chalk';
import { Command } from 'commander';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';

export function createCleanupCalibrationCommand() {
  const command = new Command('cleanup-calibration')
    .description('Clean up test products created during calibration')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed output')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.cyan(`\nCleaning up calibration products in ${targetShop.name}...`));
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const targetClient = createShopifyClient(targetShop);
        
        const calibrator = new BatchSizeCalibrator(database, targetClient);
        const deletedCount = await calibrator.cleanupCalibrationProducts(options.verbose);
        
        if (deletedCount > 0) {
          console.log(chalk.green(`\n✓ Successfully cleaned up ${deletedCount} calibration products`));
        }
        
        database.close();
        
      } catch (error) {
        console.error(chalk.red(`\n✗ Cleanup failed: ${error.message}`));
        process.exit(1);
      }
    });
    
  return command;
}

export function createCalibrateBatchCommand() {
  const command = new Command('calibrate-batch')
    .description('Find optimal batch sizes for API operations')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-o, --operation <type>', 'Operation type to calibrate (e.g., productSet, productFetch)', 'productSet')
    .option('-v, --verbose', 'Show detailed output')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.cyan(`\nCalibrating batch size for ${options.operation}...`));
        console.log(chalk.gray(`  Target shop: ${targetShop.name}`));
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const targetClient = createShopifyClient(targetShop);
        
        const calibrator = new BatchSizeCalibrator(database, targetClient);
        
        const optimalSize = await calibrator.calibrate(options.operation, {
          verbose: options.verbose
        });
        
        console.log(chalk.green(`\n✓ Optimal batch size for ${options.operation}: ${optimalSize}`));
        
        const settings = database.getSettings(`batch.${options.operation}`);
        console.log(chalk.gray('\nStored configuration:'));
        Object.entries(settings).forEach(([key, value]) => {
          console.log(chalk.gray(`  ${key}: ${JSON.stringify(value)}`));
        });
        
        // Clean up test products created during calibration
        await calibrator.cleanupCalibrationProducts(options.verbose);
        
        database.close();
        
      } catch (error) {
        console.error(chalk.red(`\n✗ Calibration failed: ${error.message}`));
        process.exit(1);
      }
    });
    
  return command;
}

class BatchSizeCalibrator {
  constructor(database, client) {
    this.db = database;
    this.client = client;
  }
  
  async calibrate(operationType, options = {}) {
    const { verbose = false } = options;
    const initialStep = 10;
    
    const results = [];
    const testedSizes = new Map(); // Cache results to avoid retesting
    
    console.log(chalk.gray(`Finding optimal batch size using adaptive search...`));
    
    // Test with initial step size
    let currentSize = initialStep;
    let lastSuccessfulSize = 0;
    let lastFailedSize = null;
    
    // Phase 1: Find initial failure point using exponential growth
    while (true) {
      if (verbose) {
        console.log(chalk.gray(`\nTesting batch size: ${currentSize}`));
      }
      
      const result = await this.testBatchSize(operationType, currentSize, verbose);
      results.push(result);
      testedSizes.set(currentSize, result);
      
      const costPerItem = result.queryCost / currentSize;
      
      if (!result.success || result.throttled) {
        const reason = result.throttled ? 'throttled' : 
                      (result.errorMessage?.includes('MAX_COST_EXCEEDED') ? 'exceeded cost limit' : 'failed');
        console.log(chalk.yellow(`  Batch size ${currentSize}: ✗ (${reason})`));
        lastFailedSize = currentSize;
        break;
      } else {
        console.log(chalk.gray(`  Batch size ${currentSize}: ✓ (cost: ${result.queryCost}, per item: ${costPerItem.toFixed(2)})`));
        lastSuccessfulSize = currentSize;
        
        // Double the size for next test (exponential growth)
        currentSize = currentSize * 2;
      }
    }
    
    // Phase 2: Binary search between last successful and first failed
    if (lastFailedSize !== null && lastSuccessfulSize > 0) {
      console.log(chalk.gray(`\nRefining between ${lastSuccessfulSize} and ${lastFailedSize}...`));
      
      let low = lastSuccessfulSize;
      let high = lastFailedSize;
      
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        
        // Check if we've already tested this size
        if (testedSizes.has(mid)) {
          const cachedResult = testedSizes.get(mid);
          if (cachedResult.success && !cachedResult.throttled) {
            low = mid;
          } else {
            high = mid;
          }
          continue;
        }
        
        if (verbose) {
          console.log(chalk.gray(`\nTesting batch size: ${mid}`));
        }
        
        const result = await this.testBatchSize(operationType, mid, verbose);
        results.push(result);
        testedSizes.set(mid, result);
        
        const costPerItem = result.queryCost / mid;
        
        if (result.success && !result.throttled) {
          console.log(chalk.gray(`  Batch size ${mid}: ✓ (cost: ${result.queryCost}, per item: ${costPerItem.toFixed(2)})`));
          low = mid;
          lastSuccessfulSize = mid;
        } else {
          const reason = result.throttled ? 'throttled' : 
                        (result.errorMessage?.includes('MAX_COST_EXCEEDED') ? 'exceeded cost limit' : 'failed');
          console.log(chalk.yellow(`  Batch size ${mid}: ✗ (${reason})`));
          high = mid;
        }
      }
    }
    
    const optimalSize = lastSuccessfulSize || initialStep;
    
    // Calculate some statistics
    const successfulResults = results.filter(r => r.success && !r.throttled);
    if (successfulResults.length > 0) {
      const costsPerItem = successfulResults.map(r => r.queryCost / r.batchSize);
      const avgCostPerItem = costsPerItem.reduce((a, b) => a + b, 0) / costsPerItem.length;
      
      console.log(chalk.gray(`\nStatistics:`));
      console.log(chalk.gray(`  Tests performed: ${results.length}`));
      console.log(chalk.gray(`  Successful batch sizes: ${successfulResults.map(r => r.batchSize).join(', ')}`));
      console.log(chalk.gray(`  Average cost per item: ${avgCostPerItem.toFixed(2)}`));
    }
    
    this.saveCalibrationResults(operationType, optimalSize, results);
    
    return optimalSize;
  }
  
  async testBatchSize(operationType, batchSize, verbose) {
    switch (operationType) {
      case 'productSet':
        return await this.testProductSetBatch(batchSize, verbose);
      case 'productFetch':
        return await this.testProductFetchBatch(batchSize, verbose);
      default:
        throw new Error(`Unknown operation type: ${operationType}`);
    }
  }
  
  async testProductSetBatch(batchSize, verbose) {
    // Use real product data from the database for accurate cost estimation
    const realProducts = this.db.db.prepare(`
      SELECT json FROM source_products 
      ORDER BY RANDOM() 
      LIMIT ?
    `).all(batchSize).map(row => JSON.parse(row.json));
    
    if (realProducts.length < batchSize) {
      throw new Error(`Not enough products in database. Need ${batchSize}, found ${realProducts.length}. Run 'metasync sync' first.`);
    }
    
    // Use real products but with test handles to avoid conflicts
    const products = realProducts.map((product, i) => ({
      ...product,
      handle: `test-calibration-${Date.now()}-${i}`,
      status: 'DRAFT'
    }));
    
    if (verbose) {
      console.log(chalk.gray(`    Using ${batchSize} real products from database for accurate cost estimation`));
    }
    
    const mutation = this.generateTestMutation(batchSize, products);
    const variables = this.generateTestVariables(batchSize, products);
    
    const startTime = Date.now();
    
    try {
      // Make a raw request to avoid the error wrapper from our client
      const baseClient = this.client._client || this.client;
      const rawResponse = await baseClient.request(mutation, { variables });
      const endTime = Date.now();
      
      // Debug: Log the full response structure if verbose
      if (verbose) {
        console.log(chalk.gray('    Full response:'), JSON.stringify(rawResponse, null, 2));
      }
      
      // Handle both wrapped and unwrapped responses
      const response = rawResponse.data || rawResponse;
      const extensions = rawResponse.extensions || {};
      
      // Extract query cost from extensions
      const cost = extensions.cost || {};
      const requestedCost = cost.requestedQueryCost || 0;
      const actualCost = cost.actualQueryCost || 0;
      const queryCost = requestedCost || actualCost;
      
      if (queryCost === 0) {
        if (verbose) {
          console.log(chalk.yellow('    Warning: No query cost information in response'));
        }
        // Estimate cost based on batch size if not provided
        // Rough estimate: 10 points base + 10 per product
        const estimatedCost = 10 + (batchSize * 10);
        if (verbose) {
          console.log(chalk.gray(`    Using estimated cost: ${estimatedCost}`));
        }
        return {
          batchSize,
          success: true,
          errorCount: 0,
          queryCost: estimatedCost,
          throttled: false,
          executionTime: endTime - startTime,
          timestamp: new Date().toISOString()
        };
      }
      
      let errorCount = 0;
      for (let i = 0; i < batchSize; i++) {
        const result = response[`product${i}`];
        if (result?.userErrors?.length > 0) {
          errorCount++;
          if (verbose) {
            console.log(chalk.yellow(`    Product ${i} errors:`, JSON.stringify(result.userErrors)));
          }
        }
      }
      
      return {
        batchSize,
        success: true, // We consider it a success if the request went through
        errorCount,
        queryCost,
        throttled: cost.throttleStatus?.currentlyAvailable === 0,
        throttleWaitTime: cost.throttleStatus?.restoreRate || 0,
        executionTime: endTime - startTime,
        timestamp: new Date().toISOString()
      };
      
    } catch (error) {
      if (verbose) {
        console.log(chalk.red(`    Full error: ${error.message}`));
        if (error.response) {
          console.log(chalk.red('    Response:'), JSON.stringify(error.response, null, 2));
        }
        if (error.errors) {
          console.log(chalk.red('    Errors:'), JSON.stringify(error.errors, null, 2));
        }
      }
      
      // Check for throttling
      if (error.response?.errors?.[0]?.extensions?.code === 'THROTTLED' ||
          error.errors?.[0]?.extensions?.code === 'THROTTLED') {
        return {
          batchSize,
          success: false,
          throttled: true,
          throttleWaitTime: 1000,
          errorMessage: 'Throttled by API',
          timestamp: new Date().toISOString()
        };
      }
      
      // Check if it's a userError that we can handle
      if (error.name === 'ShopifyAPIError' && error.message.includes('validation errors')) {
        // This is expected for test products, consider it a success
        if (verbose) {
          console.log(chalk.gray('    Treating validation errors as success for calibration'));
        }
        
        // Extract query cost from the response if available
        let queryCost = 10 + (batchSize * 10); // Default estimate
        if (error.response?.extensions?.cost) {
          const cost = error.response.extensions.cost;
          queryCost = cost.requestedQueryCost || cost.actualQueryCost || queryCost;
          if (verbose) {
            console.log(chalk.gray(`    Extracted query cost from error response: ${queryCost}`));
          }
        }
        
        return {
          batchSize,
          success: true,
          errorCount: batchSize, // All had errors but that's ok for calibration
          queryCost,
          throttled: error.response?.extensions?.cost?.throttleStatus?.currentlyAvailable === 0,
          executionTime: Date.now() - startTime,
          timestamp: new Date().toISOString()
        };
      }
      
      return {
        batchSize,
        success: false,
        throttled: false,
        errorMessage: error.message,
        timestamp: new Date().toISOString()
      };
    }
  }
  
  async testProductFetchBatch(batchSize, verbose) {
    const query = `
      query TestProductFetch {
        products(first: ${batchSize}) {
          edges {
            node {
              id
              handle
              title
              descriptionHtml
              vendor
              productType
              tags
              status
              options {
                name
                values
              }
              variants(first: 100) {
                edges {
                  node {
                    id
                    sku
                    barcode
                    price
                    compareAtPrice
                  }
                }
              }
              metafields(first: 100) {
                edges {
                  node {
                    namespace
                    key
                    value
                    type
                  }
                }
              }
              images(first: 100) {
                edges {
                  node {
                    url
                    altText
                  }
                }
              }
            }
          }
        }
      }
    `;
    
    const startTime = Date.now();
    
    try {
      const response = await this.client.request(query);
      const endTime = Date.now();
      
      const extensions = response.extensions || {};
      const cost = extensions.cost || {};
      
      return {
        batchSize,
        success: true,
        queryCost: cost.requestedQueryCost || cost.actualQueryCost || 0,
        throttled: cost.throttleStatus?.currentlyAvailable === 0,
        throttleWaitTime: cost.throttleStatus?.restoreRate || 0,
        executionTime: endTime - startTime,
        itemsReturned: response.products?.edges?.length || 0,
        timestamp: new Date().toISOString()
      };
      
    } catch (error) {
      if (error.response?.errors?.[0]?.extensions?.code === 'THROTTLED') {
        return {
          batchSize,
          success: false,
          throttled: true,
          throttleWaitTime: 1000,
          errorMessage: 'Throttled by API',
          timestamp: new Date().toISOString()
        };
      }
      
      return {
        batchSize,
        success: false,
        throttled: false,
        errorMessage: error.message,
        timestamp: new Date().toISOString()
      };
    }
  }
  
  generateTestMutation(count, products) {
    const mutations = [];
    
    for (let i = 0; i < count; i++) {
      mutations.push(`
        product${i}: productSet(input: $input${i}) {
          product {
            id
            handle
            title
          }
          userErrors {
            field
            message
          }
        }
      `);
    }
    
    return `
      mutation TestBatchProductSet(${Array.from({length: count}, (_, i) => `$input${i}: ProductSetInput!`).join(', ')}) {
        ${mutations.join('\n')}
      }
    `;
  }
  
  generateTestVariables(count, products) {
    const variables = {};
    
    for (let i = 0; i < count; i++) {
      const product = products[i];
      const timestamp = Date.now();
      
      // Get variants for this product
      const variants = this.db.getVariantsByProductGid(product.id);
      
      // Get metafields for this product
      const metafields = this.db.getMetafieldsByOwnerGid(product.id);
      
      variables[`input${i}`] = {
        title: product.title,
        handle: product.handle, // Already modified to be unique
        descriptionHtml: product.descriptionHtml,
        vendor: product.vendor,
        productType: product.productType,
        tags: product.tags || [],
        status: product.status || 'DRAFT'
      };
      
      // Add product options if they exist
      if (product.options && product.options.length > 0) {
        variables[`input${i}`].productOptions = product.options.map(opt => ({
          name: opt.name,
          values: opt.values ? opt.values.map(v => ({ name: v })) : []
        }));
      }
      
      // Add real variants data
      if (variants && variants.length > 0) {
        variables[`input${i}`].variants = variants.map((variant, idx) => {
          const variantInput = {
            sku: variant.sku ? `TEST-${variant.sku}-${timestamp}` : `TEST-SKU-${timestamp}-${i}-${idx}`,
            barcode: variant.barcode,
            price: variant.price,
            compareAtPrice: variant.compareAtPrice,
            taxable: variant.taxable,
            position: variant.position
          };
          
          // Add option values
          if (variant.selectedOptions && variant.selectedOptions.length > 0) {
            variantInput.optionValues = variant.selectedOptions.map(opt => ({
              optionName: opt.name,
              name: opt.value
            }));
          }
          
          return variantInput;
        });
      }
      
      // Add metafields if they exist
      if (metafields && metafields.length > 0) {
        variables[`input${i}`].metafields = metafields.map(mf => ({
          namespace: mf.namespace,
          key: mf.key,
          value: mf.value,
          type: mf.type
        }));
      }
      
      // Add images if they exist
      if (product.images?.edges?.length > 0) {
        variables[`input${i}`].files = product.images.edges.slice(0, 10).map(edge => ({
          originalSource: edge.node.originalSrc || edge.node.url,
          alt: edge.node.altText,
          contentType: 'IMAGE'
        }));
      }
    }
    
    return variables;
  }
  
  saveCalibrationResults(operationType, optimalSize, results) {
    const avgMetafields = this.calculateAverageMetafields();
    const avgVariants = this.calculateAverageVariants();
    
    this.db.setSetting(`batch.${operationType}.optimal`, optimalSize);
    this.db.setSetting(`batch.${operationType}.lastCalibrated`, new Date().toISOString());
    this.db.setSetting(`batch.${operationType}.results`, results);
    this.db.setSetting(`batch.${operationType}.avgMetafields`, avgMetafields);
    this.db.setSetting(`batch.${operationType}.avgVariants`, avgVariants);
    
    const successfulResults = results.filter(r => r.success);
    if (successfulResults.length > 0) {
      const avgCost = successfulResults.reduce((sum, r) => sum + (r.queryCost || 0), 0) / successfulResults.length;
      this.db.setSetting(`batch.${operationType}.avgQueryCost`, avgCost);
    }
  }
  
  calculateAverageMetafields() {
    const result = this.db.db.prepare(`
      SELECT AVG(cnt) as avg_metafields FROM (
        SELECT owner_gid, COUNT(*) as cnt 
        FROM source_metafields 
        WHERE owner_gid LIKE 'gid://shopify/Product/%'
        GROUP BY owner_gid
      )
    `).get();
    
    return result?.avg_metafields || 0;
  }
  
  calculateAverageVariants() {
    const result = this.db.db.prepare(`
      SELECT AVG(cnt) as avg_variants FROM (
        SELECT product_gid, COUNT(*) as cnt 
        FROM source_variants 
        GROUP BY product_gid
      )
    `).get();
    
    return result?.avg_variants || 0;
  }
  
  async cleanupCalibrationProducts(verbose = false) {
    console.log(chalk.cyan('\nCleaning up calibration products...'));
    
    // Search for all products with handles starting with "test-calibration"
    const searchQuery = `
      query SearchCalibrationProducts($query: String!, $first: Int!, $after: String) {
        products(first: $first, query: $query, after: $after) {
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
    `;
    
    const productsToDelete = [];
    let hasNextPage = true;
    let cursor = null;
    let pageCount = 0;
    
    // Collect all calibration products
    while (hasNextPage) {
      try {
        pageCount++;
        const response = await this.client.request(searchQuery, {
          variables: {
            query: 'handle:test-calibration*',
            first: 250,
            after: cursor
          }
        });
        
        const { edges, pageInfo } = response.data.products;
        
        for (const edge of edges) {
          const product = edge.node;
          // Double-check the handle starts with test-calibration
          if (product.handle.startsWith('test-calibration')) {
            productsToDelete.push(product);
          }
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
        
        if (verbose) {
          console.log(chalk.gray(`  Page ${pageCount}: Found ${edges.length} products`));
        }
      } catch (error) {
        console.log(chalk.yellow(`  Warning: Could not search for calibration products: ${error.message}`));
        break;
      }
    }
    
    if (productsToDelete.length === 0) {
      console.log(chalk.gray('  No calibration products found to delete'));
      return 0;
    }
    
    console.log(chalk.gray(`  Found ${productsToDelete.length} calibration products to delete`));
    
    // Delete products in batches of 10
    const batchSize = 10;
    let deletedCount = 0;
    
    for (let i = 0; i < productsToDelete.length; i += batchSize) {
      const batch = productsToDelete.slice(i, i + batchSize);
      
      // Build mutation for batch deletion
      const deleteMutation = `
        mutation DeleteCalibrationProducts {
          ${batch.map((product, index) => `
            product${index}: productDelete(input: { id: "${product.id}" }) {
              deletedProductId
              userErrors {
                field
                message
              }
            }
          `).join('\n')}
        }
      `;
      
      try {
        const response = await this.client.request(deleteMutation, {});
        
        // Count successful deletions
        for (let j = 0; j < batch.length; j++) {
          const result = response.data[`product${j}`];
          if (result.deletedProductId) {
            deletedCount++;
            if (verbose) {
              console.log(chalk.gray(`    Deleted: ${batch[j].handle}`));
            }
          } else if (result.userErrors?.length > 0) {
            console.log(chalk.yellow(`    Failed to delete ${batch[j].handle}: ${result.userErrors[0].message}`));
          }
        }
        
        process.stdout.write(chalk.gray(`\r  Deleted ${deletedCount}/${productsToDelete.length} products...`));
      } catch (error) {
        console.log(chalk.yellow(`\n  Warning: Failed to delete batch: ${error.message}`));
      }
    }
    
    console.log(chalk.green(`\n  ✓ Deleted ${deletedCount} calibration products`));
    return deletedCount;
  }
}