import chalk from 'chalk';

const PRODUCT_CREATE_MUTATION = `
  mutation ProductCreate($product: ProductCreateInput!, $media: [CreateMediaInput!]) {
    productCreate(product: $product, media: $media) {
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

const PRODUCT_UPDATE_MUTATION = `
  mutation ProductUpdate($input: ProductInput!) {
    productUpdate(input: $input) {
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

const PRODUCT_VARIANTS_BULK_CREATE = `
  mutation ProductVariantsBulkCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkCreate(productId: $productId, variants: $variants) {
      productVariants {
        id
        sku
      }
      userErrors {
        field
        message
      }
    }
  }
`;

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
    
    while (hasNextPage) {
      try {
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
        console.log(chalk.yellow(`    Warning: Could not load products: ${error.message}`));
        break;
      }
    }
    
    console.log(chalk.gray(`    Loaded ${count} existing products`));
  }
  
  findExistingProduct(handle) {
    return this.productHandleCache.get(handle) || null;
  }
  
  async apply(verbose = false) {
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
          
          // Add product options - use productOptions for create, options for update
          if (product.options && product.options.length > 0) {
            input.productOptions = product.options.map(opt => ({ 
              name: opt.name,
              values: opt.values ? opt.values.map(v => ({ name: v })) : []
            }));
          }
          
          // Prepare media separately for product creation
          let media = null;
          if (product.images?.edges?.length > 0) {
            media = product.images.edges.map(edge => ({
              originalSource: edge.node.originalSrc,
              alt: edge.node.altText || '',
              mediaContentType: 'IMAGE'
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
          
          if (existingMap?.target_gid) {
            // Update existing product
            input.id = existingMap.target_gid;
            
            // For updates, change productOptions back to options
            if (input.productOptions) {
              input.options = input.productOptions.map(opt => opt.name);
              delete input.productOptions;
            }
            
            result = await this.targetClient.request(PRODUCT_UPDATE_MUTATION, {
              variables: { input }
            });
            
            if (result.data.productUpdate.userErrors.length > 0) {
              throw new Error(result.data.productUpdate.userErrors.map(e => e.message).join(', '));
            }
            
            totalUpdated++;
            if (verbose) {
              console.log(chalk.blue(`      ✓ Updated: ${product.title}`));
            } else if (absolutePosition % 10 === 0 || i === products.length - 1) {
              // Clear line and show progress with absolute numbers
              process.stdout.clearLine(0);
              process.stdout.cursorTo(0);
              const progressText = totalProductCount > 0
                ? `    ✓ Processed ${absolutePosition}/${totalProductCount} (${totalCreated} created, ${totalUpdated} updated)`
                : `    ✓ Processed ${absolutePosition} (${totalCreated} created, ${totalUpdated} updated)`;
              console.log(chalk.blue(progressText));
            }
          } else {
            // Create new product
            result = await this.targetClient.request(PRODUCT_CREATE_MUTATION, {
              variables: { 
                product: input,
                media: media
              }
            });
            
            if (result.data.productCreate.userErrors.length > 0) {
              throw new Error(result.data.productCreate.userErrors.map(e => e.message).join(', '));
            }
            
            const newProduct = result.data.productCreate.product;
            
            // Store ID mapping
            this.db.setIdMap(
              'product',
              product.id,
              newProduct.id,
              product.handle
            );
            
            // Create variants if any exist
            if (variants && variants.length > 0) {
              const variantInputs = variants.map(variant => {
                const variantInput = {
                  barcode: variant.barcode,
                  price: variant.price,
                  compareAtPrice: variant.compareAtPrice,
                  taxable: variant.taxable
                };
                
                // Add SKU through inventoryItem
                if (variant.sku) {
                  variantInput.inventoryItem = {
                    sku: variant.sku
                  };
                }
                
                // Add option values
                if (variant.selectedOptions && variant.selectedOptions.length > 0) {
                  variantInput.optionValues = variant.selectedOptions.map(opt => ({
                    optionName: opt.name,
                    name: opt.value
                  }));
                }
                
                // Handle inventory tracking
                if (variant.inventoryItem?.inventoryLevels?.edges?.length > 0) {
                  const firstLevel = variant.inventoryItem.inventoryLevels.edges[0].node;
                  const quantity = firstLevel.quantities?.find(q => q.name === 'available')?.quantity;
                  
                  if (quantity !== undefined) {
                    variantInput.inventoryQuantities = [{
                      availableQuantity: quantity,
                      locationId: this.resolveLocationId(firstLevel.location)
                    }];
                  }
                }
                
                return variantInput;
              });
              
              // Create variants in bulk
              const variantsResult = await this.targetClient.request(PRODUCT_VARIANTS_BULK_CREATE, {
                variables: {
                  productId: newProduct.id,
                  variants: variantInputs
                }
              });
              
              if (variantsResult.data.productVariantsBulkCreate.userErrors.length > 0) {
                console.log(chalk.yellow(`      ⚠️  Warning: Could not create all variants: ${variantsResult.data.productVariantsBulkCreate.userErrors.map(e => e.message).join(', ')}`));
              }
            }
            
            totalCreated++;
            isNew = true;
            if (verbose) {
              console.log(chalk.green(`      ✓ Created: ${product.title}`));
            } else if (absolutePosition % 10 === 0 || i === products.length - 1) {
              // Clear line and show progress with absolute numbers
              process.stdout.clearLine(0);
              process.stdout.cursorTo(0);
              const progressText = totalProductCount > 0
                ? `    ✓ Processed ${absolutePosition}/${totalProductCount} (${totalCreated} created, ${totalUpdated} updated)`
                : `    ✓ Processed ${absolutePosition} (${totalCreated} created, ${totalUpdated} updated)`;
              console.log(chalk.green(progressText));
            }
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
            if (media && media.length > 2) {
              console.log(chalk.gray(`   Media: ${media.length} images`));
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
    
    return {
      applied: totalApplied,
      created: totalCreated,
      updated: totalUpdated,
      errors: totalErrors
    };
  }
  
  resolveLocationId(location) {
    // For now, just return the location ID
    // In a real implementation, you'd map this to the target store's location
    // You could look up by name or create if not exists
    return location.id;
  }
}