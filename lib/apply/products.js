import chalk from 'chalk';

const PRODUCT_CREATE_MUTATION = `
  mutation ProductCreate($input: ProductInput!) {
    productCreate(input: $input) {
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

export class ProductsApply {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async apply(verbose = false) {
    const cursor = this.db.getCursor('products_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.cyan('Applying products to target...'));
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    let totalApplied = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalErrors = 0;
    let lastSuccessfulSync = syncedThrough;
    
    const pageSize = 20; // Smaller page size for products due to complexity
    let hasMore = true;
    
    while (hasMore) {
      const products = this.db.getProductsAfter(lastSuccessfulSync, pageSize);
      
      if (products.length === 0) {
        hasMore = false;
        break;
      }
      
      if (!verbose) {
        process.stdout.write(chalk.gray(`\r  Processing ${products.length} products...`));
      } else {
        console.log(chalk.gray(`  Processing ${products.length} products...`));
      }
      
      for (const product of products) {
        try {
          const existingMap = this.db.getIdMapByHandle('product', product.handle);
          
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
            input.options = product.options.map(opt => opt.name);
          }
          
          // Build variant inputs
          if (variants && variants.length > 0) {
            input.variants = variants.map(variant => {
              const variantInput = {
                sku: variant.sku,
                barcode: variant.barcode,
                price: variant.price,
                compareAtPrice: variant.compareAtPrice,
                taxable: variant.taxable,
                position: variant.position
              };
              
              // Add options
              if (variant.selectedOptions && variant.selectedOptions.length > 0) {
                variantInput.options = variant.selectedOptions.map(opt => opt.value);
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
          }
          
          // Add images
          if (product.images?.edges?.length > 0) {
            input.images = product.images.edges.map(edge => ({
              src: edge.node.originalSrc,
              altText: edge.node.altText
            }));
          }
          
          // Add SEO
          if (product.seo) {
            input.seo = {
              title: product.seo.title,
              description: product.seo.description
            };
          }
          
          let result;
          let isNew = false;
          
          if (existingMap?.target_gid) {
            // Update existing product
            input.id = existingMap.target_gid;
            
            // For updates, we need to handle variants differently
            // We'll skip variant updates for now to keep it simple
            delete input.variants;
            
            result = await this.targetClient.request(PRODUCT_UPDATE_MUTATION, {
              variables: { input }
            });
            
            if (result.data.productUpdate.userErrors.length > 0) {
              throw new Error(result.data.productUpdate.userErrors.map(e => e.message).join(', '));
            }
            
            totalUpdated++;
            if (verbose) {
              console.log(chalk.blue(`    Updated: ${product.title}`));
            }
          } else {
            // Create new product
            result = await this.targetClient.request(PRODUCT_CREATE_MUTATION, {
              variables: { input }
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
            
            totalCreated++;
            isNew = true;
            if (verbose) {
              console.log(chalk.green(`    Created: ${product.title}`));
            }
          }
          
          totalApplied++;
          lastSuccessfulSync = product.updated_at;
          
        } catch (error) {
          totalErrors++;
          console.error(chalk.red(`\n    Error processing product ${product.handle}: ${error.message}`));
          
          // Continue with next product
          if (products.indexOf(product) === products.length - 1) {
            // This was the last product in the page, update cursor anyway
            lastSuccessfulSync = product.updated_at;
          }
        }
      }
      
      // Update cursor after each page
      this.db.setCursor('products_apply', lastSuccessfulSync);
      
      if (hasMore && products.length < pageSize) {
        hasMore = false;
      }
    }
    
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(60) + '\r');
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