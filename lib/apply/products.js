import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

// Helper to generate a batched mutation for multiple products
function generateBatchedMutation(count) {
  const mutations = [];
  
  for (let i = 0; i < count; i++) {
    mutations.push(`
      product${i}: productSet(input: $input${i}) {
        product {
          id
          handle
          title
          variants(first: 100) {
            edges {
              node {
                id
                sku
                selectedOptions {
                  name
                  value
                }
              }
            }
          }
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
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.productHandleCache = new Map();
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  
  async prepareProductInput(product, verbose = false, notices = []) {
    // Check for existing mapping from database (created by "ms map" command)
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
      input.productOptions = product.options.map(opt => ({ 
        name: opt.name,
        values: opt.values ? opt.values.map(v => ({ name: v })) : []
      }));
    }
    
    // Add variants directly to the input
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
      const processedMetafields = product.metafields.map(mf => {
        let value = mf.value;
        
        // Translate reference GIDs from source to target
        if (mf.type && mf.type.includes('reference')) {
          // Skip Company references for now - mapping not yet implemented
          if (mf.type === 'company_reference' || mf.type === 'list.company_reference') {
            if (!notices.includes('Company reference metafields skipped (not yet implemented)')) {
              notices.push('Company reference metafields skipped (not yet implemented)');
            }
            return null; // Will be filtered out
          }
          
          // Check if value contains a GID reference
          if (value && value.includes('gid://shopify/')) {
            // Extract the resource type and ID
            const gidMatch = value.match(/gid:\/\/shopify\/(\w+)\/(\d+)/);
            if (gidMatch) {
              const resourceType = gidMatch[1];
              const sourceGid = value;
              
              // Map the reference based on resource type
              if (resourceType === 'Collection') {
                const mapping = this.db.getIdMap('collection', sourceGid);
                if (mapping?.target_gid) {
                  value = mapping.target_gid;
                  if (verbose) {
                    console.log(chalk.gray(`      Mapped collection reference: ${sourceGid} → ${mapping.target_gid}`));
                  }
                } else {
                  console.log(chalk.yellow(`      Warning: No mapping found for collection reference: ${sourceGid}`));
                }
              } else if (resourceType === 'Product') {
                const mapping = this.db.getIdMap('product', sourceGid);
                if (mapping?.target_gid) {
                  value = mapping.target_gid;
                  console.log(chalk.gray(`      Mapped product reference: ${sourceGid} → ${mapping.target_gid}`));
                } else {
                  console.log(chalk.yellow(`      Warning: No mapping found for product reference: ${sourceGid}`));
                }
              } else if (resourceType === 'Metaobject') {
                const mapping = this.db.getIdMap('metaobject', sourceGid);
                if (mapping?.target_gid) {
                  value = mapping.target_gid;
                  console.log(chalk.gray(`      Mapped metaobject reference: ${sourceGid} → ${mapping.target_gid}`));
                } else {
                  console.log(chalk.yellow(`      Warning: No mapping found for metaobject reference: ${sourceGid}`));
                }
              } else if (resourceType === 'ProductVariant') {
                let mapping = this.db.getIdMap('variant', sourceGid);
                
                if (!mapping) {
                  // Try to resolve by composite key
                  const sourceVariant = this.db.getSourceVariantWithProduct(sourceGid);
                  if (sourceVariant) {
                    const opts = sourceVariant.selectedOptions || [];
                    const compositeKey = `${sourceVariant.product_handle}::${opts[0]?.value || ''}::${opts[1]?.value || ''}::${opts[2]?.value || ''}`;
                    
                    if (verbose) {
                      console.log(chalk.gray(`    Trying to resolve variant ${sourceGid} with composite key: ${compositeKey}`));
                    }
                    
                    // Look for existing mapping with this composite key
                    const auxMapping = this.db.db.prepare(`
                      SELECT * FROM id_maps 
                      WHERE resource_type = 'variant' AND aux_key = ?
                    `).get(compositeKey);
                    
                    if (auxMapping) {
                      // Cache direct GID mapping for efficiency
                      this.db.setIdMap('variant', sourceGid, auxMapping.target_gid, compositeKey);
                      mapping = auxMapping;
                      if (verbose) {
                        console.log(chalk.gray(`    Found variant mapping via composite key`));
                      }
                    }
                  }
                }
                
                if (mapping?.target_gid) {
                  value = mapping.target_gid;
                  if (verbose) {
                    console.log(chalk.gray(`      Mapped variant reference: ${sourceGid} → ${mapping.target_gid}`));
                  }
                } else {
                  // Throw error for missing variant reference
                  throw new SyncError(
                    `Variant reference not found in target store`,
                    {
                      metafield: `${mf.namespace}.${mf.key}`,
                      sourceVariantGid: sourceGid,
                      productHandle: product.handle,
                      message: `The variant ${sourceGid} referenced in metafield ${mf.namespace}.${mf.key} does not exist in the target store`
                    }
                  );
                }
              } else {
                // Handle any other reference type that we don't have mappings for
                // This includes Page, etc. (Company is handled earlier)
                console.log(chalk.yellow(`    Skipping metafield ${mf.namespace}.${mf.key}: ${resourceType} reference ${sourceGid} cannot be mapped`));
                return null; // Will be filtered out
              }
            }
          }
          
          // Handle list references (JSON array of GIDs)
          if (mf.type.includes('list.reference')) {
            try {
              const refs = JSON.parse(value);
              if (Array.isArray(refs)) {
                const mappedRefs = refs.map(ref => {
                  if (ref && ref.includes('gid://shopify/')) {
                    const gidMatch = ref.match(/gid:\/\/shopify\/(\w+)\/(\d+)/);
                    if (gidMatch) {
                      const resourceType = gidMatch[1];
                      const sourceGid = ref;
                      
                      if (resourceType === 'Collection') {
                        const mapping = this.db.getIdMap('collection', sourceGid);
                        return mapping?.target_gid || ref;
                      } else if (resourceType === 'Product') {
                        const mapping = this.db.getIdMap('product', sourceGid);
                        return mapping?.target_gid || ref;
                      } else if (resourceType === 'Metaobject') {
                        const mapping = this.db.getIdMap('metaobject', sourceGid);
                        return mapping?.target_gid || ref;
                      } else if (resourceType === 'ProductVariant') {
                        let mapping = this.db.getIdMap('variant', sourceGid);
                        
                        if (!mapping) {
                          // Try to resolve by composite key
                          const sourceVariant = this.db.getSourceVariantWithProduct(sourceGid);
                          if (sourceVariant) {
                            const opts = sourceVariant.selectedOptions || [];
                            const compositeKey = `${sourceVariant.product_handle}::${opts[0]?.value || ''}::${opts[1]?.value || ''}::${opts[2]?.value || ''}`;
                            
                            const auxMapping = this.db.db.prepare(`
                              SELECT * FROM id_maps 
                              WHERE resource_type = 'variant' AND aux_key = ?
                            `).get(compositeKey);
                            
                            if (auxMapping) {
                              this.db.setIdMap('variant', sourceGid, auxMapping.target_gid, compositeKey);
                              mapping = auxMapping;
                            }
                          }
                        }
                        
                        if (mapping?.target_gid) {
                          return mapping.target_gid;
                        } else {
                          // Throw error for missing variant reference in list
                          throw new SyncError(
                            `Variant reference not found in target store (list)`,
                            {
                              metafield: `${mf.namespace}.${mf.key}`,
                              sourceVariantGid: sourceGid,
                              productHandle: product.handle,
                              message: `The variant ${sourceGid} in list reference for metafield ${mf.namespace}.${mf.key} does not exist in the target store`
                            }
                          );
                        }
                      } else {
                        // Unknown reference type - skip it
                        console.log(chalk.yellow(`      Warning: ${resourceType} ${sourceGid} cannot be mapped, skipping from list`));
                        return null;
                      }
                    }
                  }
                  return ref;
                });
                // Filter out null values (missing references)
                const validRefs = mappedRefs.filter(r => r !== null);
                if (validRefs.length === 0) {
                  // If all references are missing, skip this metafield
                  console.log(chalk.yellow(`      Skipping metafield ${mf.namespace}.${mf.key}: all references missing`));
                  return null;
                }
                value = JSON.stringify(validRefs);
              }
            } catch (e) {
              // Not valid JSON, keep original value
            }
          }
        }
        
        return {
          namespace: mf.namespace,
          key: mf.key,
          value: value,
          type: mf.type
        };
      }).filter(mf => mf !== null); // Filter out null metafields
      
      // Only add metafields if we have any valid ones
      if (processedMetafields.length > 0) {
        input.metafields = processedMetafields;
      }
    }
    
    // Add ID for updates
    if (existingMap?.target_gid) {
      input.id = existingMap.target_gid;
    }
    
    return {
      input,
      product,
      isUpdate: !!existingMap?.target_gid
    };
  }
  
  async processBatch(products, verbose = false, notices = []) {
    const startTime = Date.now();
    
    // Prepare all product inputs in parallel
    const prepareStart = Date.now();
    const preparedProducts = await Promise.all(
      products.map((product, index) => 
        this.prepareProductInput(product, verbose, notices).then(prepared => ({
          ...prepared,
          index
        }))
      )
    );
    const prepareTime = Date.now() - prepareStart;
    
    // Build batch inputs and mappings from prepared products
    const batchInputs = {};
    const productMappings = [];
    
    for (const prepared of preparedProducts) {
      batchInputs[`input${prepared.index}`] = prepared.input;
      productMappings.push({
        product: prepared.product,
        index: prepared.index,
        isUpdate: prepared.isUpdate
      });
    }
    
    // Generate and execute batched mutation
    const batchMutation = generateBatchedMutation(products.length);
    const mutationStart = Date.now();
    const result = await this.targetClient.request(batchMutation, {
      variables: batchInputs
    });
    const mutationTime = Date.now() - mutationStart;
    
    if (verbose) {
      console.log(chalk.gray(`\n    Batch timing: prep=${prepareTime}ms, mutation=${mutationTime}ms, total=${Date.now() - startTime}ms`));
    }
    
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
        
        // Store variant mappings if variants are returned
        if (productResult.product.variants && productResult.product.variants.edges) {
          const sourceVariants = this.db.getVariantsByProductGid(mapping.product.id);
          const targetVariants = productResult.product.variants.edges.map(e => e.node);
          
          // Match variants by composite key (product handle + option values)
          for (const sourceVariant of sourceVariants) {
            // Build composite key from source variant options
            const sourceOpts = sourceVariant.selectedOptions || [];
            const compositeKey = `${mapping.product.handle}::${sourceOpts[0]?.value || ''}::${sourceOpts[1]?.value || ''}::${sourceOpts[2]?.value || ''}`;
            
            // Match by exact option values
            const targetVariant = targetVariants.find(tv => {
              const targetOpts = tv.selectedOptions || [];
              // Match if all option values are exactly the same
              return targetOpts.length === sourceOpts.length &&
                     targetOpts.every((opt, idx) => opt.value === sourceOpts[idx]?.value);
            });
            
            if (targetVariant) {
              this.db.setIdMap(
                'variant',
                sourceVariant.id,
                targetVariant.id,
                compositeKey  // Use composite key as aux_key
              );
              if (verbose) {
                console.log(chalk.gray(`        Mapped variant: ${compositeKey} ${sourceVariant.id} → ${targetVariant.id}`));
              }
            } else {
              // Throw error if variant cannot be mapped
              throw new SyncError(
                `Failed to map variant after product sync`,
                {
                  sourceVariantGid: sourceVariant.id,
                  productHandle: mapping.product.handle,
                  compositeKey: compositeKey,
                  sourceOptions: sourceOpts,
                  targetVariantCount: targetVariants.length,
                  message: `Could not find matching variant in target store for composite key: ${compositeKey}`
                }
              );
            }
          }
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
  
  async applyByHandle(handle, verbose = true) {
    console.log(chalk.cyan(`Looking for product with handle: ${handle}`));
    console.log(chalk.gray('    Using pre-computed mappings from "ms map" command'));
    
    // Get the product from database
    const product = this.db.db.prepare(`
      SELECT * FROM source_products WHERE handle = ?
    `).get(handle);
    
    if (!product) {
      console.log(chalk.red(`  Product not found in database: ${handle}`));
      return {
        applied: 0,
        created: 0,
        updated: 0,
        errors: 1,
        stopped: true
      };
    }
    
    const productData = {
      ...JSON.parse(product.json),
      source_gid: product.source_gid,
      handle: product.handle,
      updated_at: product.updated_at
    };
    
    console.log(chalk.gray('\n📋 Product Details from Database:'));
    console.log(chalk.gray(`  Handle: ${productData.handle}`));
    console.log(chalk.gray(`  Title: ${productData.title}`));
    console.log(chalk.gray(`  Source GID: ${productData.id}`));
    console.log(chalk.gray(`  Updated at: ${productData.updatedAt}`));
    console.log(chalk.gray(`  Vendor: ${productData.vendor || 'N/A'}`));
    console.log(chalk.gray(`  Product Type: ${productData.productType || 'N/A'}`));
    console.log(chalk.gray(`  Status: ${productData.status}`));
    
    // Check for metafields
    if (productData.metafields && productData.metafields.length > 0) {
      console.log(chalk.cyan(`\n📌 Metafields (${productData.metafields.length}):`));
      for (const mf of productData.metafields) {
        console.log(chalk.gray(`  - ${mf.namespace}.${mf.key}: ${mf.value} (${mf.type})`));
      }
    } else {
      console.log(chalk.yellow('\n⚠️  No metafields found in source data'));
    }
    
    // Check for variants
    const variants = this.db.getVariantsByProductGid(productData.id);
    if (variants && variants.length > 0) {
      console.log(chalk.cyan(`\n📦 Variants (${variants.length}):`));
      for (const variant of variants.slice(0, 3)) {
        console.log(chalk.gray(`  - ${variant.title || 'Default'}: SKU=${variant.sku}, Price=${variant.price}`));
      }
      if (variants.length > 3) {
        console.log(chalk.gray(`  ... and ${variants.length - 3} more`));
      }
    }
    
    
    try {
      // Process this single product
      const results = await this.processBatch([productData], true, []);
      
      if (results.failed.length > 0) {
        const firstError = results.failed[0];
        console.error(chalk.red(`\n❌ Error: ${firstError.errors.map(e => e.message).join(', ')}`));
        
        // Show the input that was sent
        const prepared = await this.prepareProductInput(productData, options.verbose, []);
        console.log(chalk.yellow('\n📤 Input sent to API:'));
        console.log(chalk.gray(JSON.stringify(prepared.input, null, 2)));
        
        return {
          applied: 0,
          created: results.created,
          updated: results.updated,
          errors: 1,
          stopped: true
        };
      }
      
      console.log(chalk.green('\n✓ Product applied successfully'));
      
      // Verify metafields were applied by fetching the product from target
      if (verbose && productData.metafields && productData.metafields.length > 0) {
        console.log(chalk.cyan('\n🔍 Verifying metafields in target...'));
        // This would require an additional query to verify
        console.log(chalk.gray('  (Verification requires additional API call - skipped)'));
      }
      
      return {
        applied: 1,
        created: results.created,
        updated: results.updated,
        errors: 0
      };
      
    } catch (error) {
      console.error(chalk.red(`\n❌ Error applying product: ${error.message}`));
      return {
        applied: 0,
        created: 0,
        updated: 0,
        errors: 1,
        stopped: true
      };
    }
  }
  
  async apply(verbose = false, batchSize = null) {
    process.stdout.write(chalk.cyan('  Applying products...'));
    
    const cursor = this.db.getCursor('products_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    const notices = []; // Collect notices to display at the end
    
    // Use calibrated batch size if available, otherwise default to 10
    if (!batchSize) {
      batchSize = this.db.getSetting('batch.productSet.optimal', 10);
      const lastCalibrated = this.db.getSetting('batch.productSet.lastCalibrated');
      if (verbose) {
        if (lastCalibrated) {
          console.log(chalk.gray(`    Using calibrated batch size: ${batchSize} (calibrated ${new Date(lastCalibrated).toLocaleDateString()})`));
        } else {
          console.log(chalk.gray(`    Using default batch size: ${batchSize}`));
        }
      }
    } else if (verbose) {
      console.log(chalk.gray(`    Using specified batch size: ${batchSize}`));
    }
    if (verbose) {
      console.log(chalk.gray('    Using pre-computed mappings from "ms map" command'));
    }
    
    if (cursor && syncedThrough !== '1970-01-01T00:00:00Z') {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    // Get total count of products to process
    let totalProductCount = 0;
    try {
      const countResult = this.db.db.prepare(`
        SELECT COUNT(*) as count FROM source_products WHERE updated_at > ?
      `).get(syncedThrough);
      totalProductCount = countResult.count;
      if (totalProductCount > 0 && verbose) {
        console.log(chalk.gray(`    ${totalProductCount} products to process`));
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
    
    const pageSize = batchSize * 2; // Fetch more than batch size to keep pipeline full
    let hasMore = true;
    
    while (hasMore) {
      const products = this.db.getProductsAfter(lastSuccessfulSync, pageSize);
      
      if (products.length === 0) {
        hasMore = false;
        break;
      }
      
      // Process products in batches
      for (let i = 0; i < products.length; i += batchSize) {
        const batch = products.slice(i, i + batchSize);
        const batchStartPosition = absolutePosition + 1;
        absolutePosition += batch.length;
        
        // Show batch progress inline with the "Applying products" message
        const batchNumber = Math.floor((batchStartPosition - 1) / batchSize) + 1;
        const batchInfo = totalProductCount > 0
          ? `(batch ${batchNumber}: products ${batchStartPosition}-${absolutePosition} of ${totalProductCount})`
          : `(batch ${batchNumber}: products ${batchStartPosition}-${absolutePosition})`;
        process.stdout.write('\r' + chalk.cyan('  Applying products... ') + chalk.cyan(batchInfo) + ' '.repeat(20));
        
        try {
          const results = await this.processBatch(batch, verbose, notices);
          
          totalCreated += results.created;
          totalUpdated += results.updated;
          totalApplied += results.created + results.updated;
          
          // Handle errors
          if (results.failed.length > 0) {
            totalErrors += results.failed.length;
            
            // Clear the progress line and report error
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            
            // Report the first error in detail
            const firstError = results.failed[0];
            console.error(chalk.red(`\n❌ Error processing product: ${firstError.product.handle}`));
            console.error(chalk.red(`   Error message: ${firstError.errors.map(e => e.message).join(', ')}`));
            
            // Output detailed product information for debugging
            console.log(chalk.yellow('\n📋 Product Details:'));
            console.log(chalk.gray(`   Handle: ${firstError.product.handle}`));
            console.log(chalk.gray(`   Title: ${firstError.product.title}`));
            console.log(chalk.gray(`   Source GID: ${firstError.product.id}`));
            console.log(chalk.gray(`   Updated at: ${firstError.product.updated_at}`));
            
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
              failedAt: firstError.product.handle
            };
          }
          
          // Update last successful sync to the last product in the batch
          lastSuccessfulSync = batch[batch.length - 1].updated_at;
          
        } catch (error) {
          totalErrors++;
          
          // Clear the progress line
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          
          // Use error handler with stack trace
          handleError(
            error instanceof SyncError ? error : new SyncError(`Batch processing failed: ${error.message}`, { batch }),
            'BATCH_PROCESS',
            batch[0],
            false // Don't exit, we handle it here
          );
          
          console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
          console.log(chalk.cyan('   metasync sync apply'));
          
          // Update cursor to last successful item before failing
          if (lastSuccessfulSync !== syncedThrough) {
            this.db.setCursor('products_apply', lastSuccessfulSync);
            console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
          }
          
          return {
            applied: totalApplied,
            created: totalCreated,
            updated: totalUpdated,
            errors: totalErrors,
            stopped: true
          };
        }
      }
      
      // Update cursor after processing all batches
      this.db.setCursor('products_apply', lastSuccessfulSync);
      
      if (hasMore && products.length < pageSize) {
        hasMore = false;
      }
    }
    
    // Add inventory notice
    notices.push('Inventory quantities require separate API calls');
    
    // Clear the ephemeral progress and write the final result
    process.stdout.write('\r' + chalk.green(`  ✓ Applied ${totalApplied} products (${totalCreated} created, ${totalUpdated} updated)`) + ' '.repeat(20) + '\n');
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
    }
    
    return {
      applied: totalApplied,
      created: totalCreated,
      updated: totalUpdated,
      errors: totalErrors,
      notices: notices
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