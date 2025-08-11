import chalk from 'chalk';

const PRODUCT_SET_MUTATION = `
  mutation ProductSet($input: ProductSetInput!) {
    productSet(input: $input) {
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
  }
`;

// Helper to generate a batched mutation for multiple products
function generateBatchedMutation(count) {
  const mutations = [];
  const fragmentDefinitions = [];
  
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
    mutation BatchProductSet(${Array.from({length: count}, (_, i) => `$input${i}: ProductSetInput!`).join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

const GET_PRODUCT_BY_HANDLE = `
  query GetProductByHandle($handle: String!) {
    productByHandle(handle: $handle) {
      id
      handle
    }
  }
`;

export class ProductsApply {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
    this.productHandleCache = new Map();
  }
  
  async loadExistingProducts() {
    if (this.productHandleCache.size > 0) return; // Already loaded
    
    console.log(chalk.gray('  Loading existing products from target...'));
    
    const query = `
      query GetProducts($first: Int!, $after: String) {
        products(first: $first, after: $after) {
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
    `;
    
    let cursor = null;
    let hasNextPage = true;
    let count = 0;
    let pageCount = 0;
    
    while (hasNextPage) {
      try {
        pageCount++;
        // Show loading progress
        process.stdout.write(chalk.gray(`\r    Loading products... (page ${pageCount}, ${count} loaded so far)`));
        
        const response = await this.targetClient.request(query, {
          variables: { first: 250, after: cursor }
        });
        
        const { edges, pageInfo } = response.data.products;
        
        for (const edge of edges) {
          const product = edge.node;
          this.productHandleCache.set(product.handle, product);
          count++;
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
        console.log(chalk.yellow(`    Warning: Could not load products: ${error.message}`));
        break;
      }
    }
    
    // Clear the loading line and show final count
    process.stdout.clearLine(0);
    process.stdout.cursorTo(0);
    console.log(chalk.gray(`    Loaded ${count} existing products`));
  }
  
  findExistingProduct(handle) {
    return this.productHandleCache.get(handle) || null;
  }
  
  async processBatch(products, verbose = false) {
    const batchInputs = {};
    const productMappings = [];
    
    // Prepare all product inputs
    for (let i = 0; i < products.length; i++) {
      const product = products[i];
      
      // Check for existing mapping
      let existingMap = this.db.getIdMapByHandle('product', product.handle);
      if (!existingMap || !existingMap.target_gid) {
        const existingProduct = this.findExistingProduct(product.handle);
        if (existingProduct) {
          this.db.setIdMap('product', product.id, existingProduct.id, product.handle);
          existingMap = { target_gid: existingProduct.id };
        }
      }
      
      // Get variants for this product
      const variants = this.db.getVariantsByProductGid(product.id);
      
      // Build product input
      const input = {
        title: product.title,
        handle: product.handle,
        descriptionHtml: product.descriptionHtml,
        vendor: product.vendor,
        productType: product.productType,
        tags: product.tags,
        status: product.status
      };
      
      // Add product options
      if (product.options && product.options.length > 0) {
        input.productOptions = product.options.map(opt => ({ 
          name: opt.name,
          values: opt.values ? opt.values.map(v => ({ name: v })) : []
        }));
      }
      
      // Add variants directly to the input
      if (variants && variants.length > 0) {
        input.variants = await Promise.all(variants.map(async variant => {
          const variantInput = {
            sku: variant.sku,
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
        }));
      }
      
      // Add images as files
      if (product.images?.edges?.length > 0) {
        input.files = product.images.edges.map(edge => ({
          originalSource: edge.node.originalSrc,
          alt: edge.node.altText || '',
          contentType: 'IMAGE'
        }));
      }
      
      // Add SEO
      if (product.seo) {
        input.seo = {
          title: product.seo.title,
          description: product.seo.description
        };
      }
      
      // Add metafields if present
      if (product.metafields && product.metafields.length > 0) {
        input.metafields = product.metafields.map(mf => ({
          namespace: mf.namespace,
          key: mf.key,
          value: mf.value,
          type: mf.type
        }));
      }
      
      // Add ID for updates
      if (existingMap?.target_gid) {
        input.id = existingMap.target_gid;
      }
      
      batchInputs[`input${i}`] = input;
      productMappings.push({
        product,
        index: i,
        isUpdate: !!existingMap?.target_gid
      });
    }
    
    // Generate and execute batched mutation
    const batchMutation = generateBatchedMutation(products.length);
    const result = await this.targetClient.request(batchMutation, {
      variables: batchInputs
    });
    
    // Process results
    const results = {
      created: 0,
      updated: 0,
      errors: 0,
      failed: []
    };
    
    for (const mapping of productMappings) {
      const resultKey = `product${mapping.index}`;
      const productResult = result.data[resultKey];
      
      if (productResult.userErrors && productResult.userErrors.length > 0) {
        results.errors++;
        results.failed.push({
          product: mapping.product,
          errors: productResult.userErrors
        });
      } else {
        if (!mapping.isUpdate) {
          // Store ID mapping for new products
          this.db.setIdMap(
            'product',
            mapping.product.id,
            productResult.product.id,
            mapping.product.handle
          );
          results.created++;
        } else {
          results.updated++;
        }
        
        if (verbose) {
          const action = mapping.isUpdate ? 'Updated' : 'Created';
          const color = mapping.isUpdate ? chalk.blue : chalk.green;
          console.log(color(`      ✓ ${action}: ${mapping.product.title}`));
        }
      }
    }
    
    return results;
  }
  
  async apply(verbose = false, batchSize = 10) {
    const cursor = this.db.getCursor('products_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.cyan('Applying products to target...'));
    
    // Load existing products from target to avoid individual lookups
    await this.loadExistingProducts();
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    // Get total count of products to process
    let totalProductCount = 0;
    try {
      const countResult = this.db.db.prepare(`
        SELECT COUNT(*) as count FROM source_products WHERE updated_at > ?
      `).get(syncedThrough);
      totalProductCount = countResult.count;
      if (totalProductCount > 0) {
        console.log(chalk.gray(`  ${totalProductCount} products to process`));
      }
    } catch (e) {
      // Count failed, continue without it
    }
    
    let totalApplied = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalErrors = 0;
    let lastSuccessfulSync = syncedThrough;
    let absolutePosition = 0;
    
    const pageSize = 20; // Smaller page size for products due to complexity
    let hasMore = true;
    
    while (hasMore) {
      const products = this.db.getProductsAfter(lastSuccessfulSync, pageSize);
      
      if (products.length === 0) {
        hasMore = false;
        break;
      }
      
      console.log(chalk.gray(`  Processing batch of ${products.length} products...`));
      
      for (let i = 0; i < products.length; i++) {
        const product = products[i];
        absolutePosition++;
        
        // Show progress with absolute numbering
        if (!verbose) {
          // Clear the entire line first, then write the new status
          process.stdout.clearLine(0);
          process.stdout.cursorTo(0);
          const progressText = totalProductCount > 0 
            ? `    Processing (${absolutePosition}/${totalProductCount}): ${product.handle.substring(0, 50)}...`
            : `    Processing (${absolutePosition}): ${product.handle.substring(0, 50)}...`;
          process.stdout.write(chalk.gray(progressText));
        } else {
          const progressText = totalProductCount > 0
            ? `    Processing (${absolutePosition}/${totalProductCount}): ${product.handle}`
            : `    Processing (${absolutePosition}): ${product.handle}`;
          console.log(chalk.gray(progressText));
        }
        try {
          // First check our ID map
          let existingMap = this.db.getIdMapByHandle('product', product.handle);
          
          // If no mapping exists, check if the product exists in the target store
          if (!existingMap || !existingMap.target_gid) {
            const existingProduct = this.findExistingProduct(product.handle);
            if (existingProduct) {
              // Store the mapping for future use
              this.db.setIdMap(
                'product',
                product.id,
                existingProduct.id,
                product.handle
              );
              existingMap = { target_gid: existingProduct.id };
              
              if (verbose) {
                console.log(chalk.yellow(`    Found existing product in target: ${product.handle}`));
              }
            }
          }
          
          // Get variants for this product
          const variants = this.db.getVariantsByProductGid(product.id);
          
          // Build product input for productSet mutation
          const input = {
            title: product.title,
            handle: product.handle,
            descriptionHtml: product.descriptionHtml,
            vendor: product.vendor,
            productType: product.productType,
            tags: product.tags,
            status: product.status
          };
          
          // Add product options
          if (product.options && product.options.length > 0) {
            input.productOptions = product.options.map(opt => ({ 
              name: opt.name,
              values: opt.values ? opt.values.map(v => ({ name: v })) : []
            }));
          }
          
          // Add variants directly to the input
          if (variants && variants.length > 0) {
            input.variants = await Promise.all(variants.map(async variant => {
              const variantInput = {
                sku: variant.sku,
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
              
              // Skip inventory tracking for now - needs to be activated after variant creation
              // Inventory will be handled in a separate step after the product/variants are created
              // This avoids the "inventory item is not stocked at the location" error
              
              return variantInput;
            }));
          }
          
          // Add images as files
          if (product.images?.edges?.length > 0) {
            input.files = product.images.edges.map(edge => ({
              originalSource: edge.node.originalSrc,
              alt: edge.node.altText || '',
              contentType: 'IMAGE'
            }));
          }
          
          // Add SEO
          if (product.seo) {
            input.seo = {
              title: product.seo.title,
              description: product.seo.description
            };
          }
          
          // Add metafields if present
          if (product.metafields && product.metafields.length > 0) {
            input.metafields = product.metafields.map(mf => ({
              namespace: mf.namespace,
              key: mf.key,
              value: mf.value,
              type: mf.type
            }));
          }
          
          let result;
          let isNew = false;
          
          // Add ID for updates
          if (existingMap?.target_gid) {
            input.id = existingMap.target_gid;
          }
          
          // Execute productSet mutation (handles both create and update)
          result = await this.targetClient.request(PRODUCT_SET_MUTATION, {
            variables: { input }
          });
          
          if (result.data.productSet.userErrors.length > 0) {
            throw new Error(result.data.productSet.userErrors.map(e => e.message).join(', '));
          }
          
          const resultProduct = result.data.productSet.product;
          
          // Store ID mapping if this was a create
          if (!existingMap?.target_gid) {
            this.db.setIdMap(
              'product',
              product.id,
              resultProduct.id,
              product.handle
            );
            totalCreated++;
            isNew = true;
            if (verbose) {
              console.log(chalk.green(`      ✓ Created: ${product.title}`));
              // Note about inventory
              if (variants?.some(v => v.inventoryItem?.inventoryLevels?.edges?.length > 0)) {
                console.log(chalk.yellow(`        Note: Inventory quantities not set (requires separate activation step)`));
              }
            }
          } else {
            totalUpdated++;
            if (verbose) {
              console.log(chalk.blue(`      ✓ Updated: ${product.title}`));
            }
          }
          
          // Show progress for non-verbose mode
          if (!verbose && (absolutePosition % 10 === 0 || i === products.length - 1)) {
            // Clear line and show progress with absolute numbers
            process.stdout.clearLine(0);
            process.stdout.cursorTo(0);
            const progressText = totalProductCount > 0
              ? `    ✓ Processed ${absolutePosition}/${totalProductCount} (${totalCreated} created, ${totalUpdated} updated)`
              : `    ✓ Processed ${absolutePosition} (${totalCreated} created, ${totalUpdated} updated)`;
            console.log(isNew ? chalk.green(progressText) : chalk.blue(progressText));
          }
          
          totalApplied++;
          lastSuccessfulSync = product.updated_at;
          
        } catch (error) {
          totalErrors++;
          
          // Clear the processing line if not in verbose mode
          if (!verbose) {
            process.stdout.clearLine(0);
            process.stdout.cursorTo(0);
          }
          
          console.error(chalk.red(`\n❌ Error processing product: ${product.handle}`));
          console.error(chalk.red(`   Error message: ${error.message}`));
          
          // Output detailed product information for debugging
          console.log(chalk.yellow('\n📋 Product Details:'));
          console.log(chalk.gray(`   Handle: ${product.handle}`));
          console.log(chalk.gray(`   Title: ${product.title}`));
          console.log(chalk.gray(`   Source GID: ${product.id}`));
          console.log(chalk.gray(`   Updated at: ${product.updated_at}`));
          console.log(chalk.gray(`   Vendor: ${product.vendor}`));
          console.log(chalk.gray(`   Product Type: ${product.productType}`));
          console.log(chalk.gray(`   Status: ${product.status}`));
          
          if (product.variants && product.variants.length > 0) {
            console.log(chalk.gray(`   Variants: ${product.variants.length}`));
            for (const variant of product.variants.slice(0, 3)) {
              console.log(chalk.gray(`     - ${variant.title || 'Default'}: SKU=${variant.sku}, Price=${variant.price}`));
            }
            if (product.variants.length > 3) {
              console.log(chalk.gray(`     ... and ${product.variants.length - 3} more`));
            }
          }
          
          if (product.metafields && product.metafields.length > 0) {
            console.log(chalk.yellow('\n   Metafields:'));
            for (const mf of product.metafields) {
              console.log(chalk.gray(`     - ${mf.namespace}.${mf.key}: ${mf.value} (${mf.type})`));
            }
          }
          
          if (input) {
            console.log(chalk.yellow('\n📤 Input sent to API:'));
            // Truncate input for readability but show structure
            const truncatedInput = JSON.parse(JSON.stringify(input));
            if (truncatedInput.variants && truncatedInput.variants.length > 2) {
              truncatedInput.variants = [
                ...truncatedInput.variants.slice(0, 2),
                { "...": `and ${truncatedInput.variants.length - 2} more variants` }
              ];
            }
            if (truncatedInput.files && truncatedInput.files.length > 2) {
              console.log(chalk.gray(`   Files: ${truncatedInput.files.length} images`));
              delete truncatedInput.files;
            }
            console.log(chalk.gray(JSON.stringify(truncatedInput, null, 2)));
          }
          
          // Check if this was a validation error about metafield definitions
          if (error.message.includes('metafield definition')) {
            console.log(chalk.yellow('\n⚠️  This appears to be a metafield definition issue.'));
            console.log(chalk.yellow('   Ensure all metafield definitions are created in the target store first.'));
            console.log(chalk.yellow('   Run: metasync list-metafields -o PRODUCT'));
          }
          
          // Check if this was a location/inventory error
          if (error.message.includes('location') || error.message.includes('inventory')) {
            console.log(chalk.yellow('\n⚠️  This appears to be an inventory/location issue.'));
            console.log(chalk.yellow('   Ensure all required locations exist in the target store.'));
          }
          
          console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
          console.log(chalk.cyan('   metasync sync apply'));
          
          // Update cursor to last successful item before failing
          if (lastSuccessfulSync !== syncedThrough) {
            this.db.setCursor('products_apply', lastSuccessfulSync);
            console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
          }
          
          // Return early to stop processing
          return {
            applied: totalApplied,
            created: totalCreated,
            updated: totalUpdated,
            errors: totalErrors,
            stopped: true,
            failedAt: product.handle
          };
        }
      }
      
      // Clear the progress line after each batch
      if (!verbose) {
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
      }
      
      // Update cursor after each page
      this.db.setCursor('products_apply', lastSuccessfulSync);
      
      if (hasMore && products.length < pageSize) {
        hasMore = false;
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} products`));
    if (totalCreated > 0) {
      console.log(chalk.green(`    Created: ${totalCreated}`));
    }
    if (totalUpdated > 0) {
      console.log(chalk.blue(`    Updated: ${totalUpdated}`));
    }
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
    }
    
    console.log(chalk.yellow('\n  ⚠️  Note: Inventory quantities are not synced. This requires:'));
    console.log(chalk.gray('     1. Activating inventory tracking at each location for each variant'));
    console.log(chalk.gray('     2. Setting inventory quantities after activation'));
    console.log(chalk.gray('     This is a Shopify API limitation that requires additional API calls.'));
    
    return {
      applied: totalApplied,
      created: totalCreated,
      updated: totalUpdated,
      errors: totalErrors
    };
  }
  
  async resolveLocationId(location) {
    // Check if we have a mapping for this location by source GID
    const mapping = this.db.getIdMap('location', location.id);
    if (mapping?.target_gid) {
      return mapping.target_gid;
    }
    
    // Try to resolve by name (aux_key)
    const nameMapping = this.db.getIdMapByAuxKey('location', location.name);
    if (nameMapping?.target_gid) {
      return nameMapping.target_gid;
    }
    
    // If no mapping found, we need to create the location
    // Import and use LocationsApply to resolve
    const { LocationsApply } = await import('./locations.js');
    const locationsApply = new LocationsApply(this.db, this.targetClient);
    await locationsApply.loadExistingLocations();
    
    const locationId = await locationsApply.resolveLocation(location.name);
    if (locationId) {
      return locationId;
    }
    
    // Fallback: return original ID (will likely cause an error)
    console.log(chalk.yellow(`    Warning: Could not resolve location "${location.name}"`));
    return location.id;
  }
}