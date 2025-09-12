import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { handleError, SyncError, UserWorkflowError } from '../utils/error-handler.js';
import { ReferenceResolver } from '../utils/reference-resolver.js';
import { OutputFormatter } from '../utils/output.js';
import { AdaptiveBatchManager } from '../utils/adaptive-batch-manager.js';
import { PublicationsApply } from './publications.js';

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

export class ProductsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'products');
    this.productHandleCache = new Map();
    this.skipAutoMapping = options.skipAutoMapping || false;
    this.referenceResolver = new ReferenceResolver(database, targetClient, options);
    this.publicationsApply = new PublicationsApply(database, targetClient, options);
    this.publicationMapping = null;
  }
  
  async checkTargetProductExists(handle) {
    // Check cache first
    if (this.productHandleCache.has(handle)) {
      return this.productHandleCache.get(handle);
    }
    
    try {
      const response = await this.targetClient.request(GET_PRODUCT_BY_HANDLE, {
        variables: { handle }
      });
      
      const product = response.data.productByHandle;
      this.productHandleCache.set(handle, product);
      return product;
    } catch (error) {
      // Product doesn't exist
      this.productHandleCache.set(handle, null);
      return null;
    }
  }
  
  
  async prepareProductInput(product, verbose = false, notices = []) {
    // Reset reference resolver notices for this product
    this.referenceResolver.notices = [];
    
    // Check for existing mapping from database
    let existingMap = this.db.getIdMapByHandle('product', product.handle);
    
    // If no mapping exists, check if product exists in target store
    if (!existingMap && !this.skipAutoMapping) {
      const targetProduct = await this.checkTargetProductExists(product.handle);
      if (targetProduct) {
        // Create mapping for existing product
        this.db.setIdMap('product', product.id, targetProduct.id, product.handle);
        existingMap = { target_gid: targetProduct.id };
        if (verbose) {
          console.log(chalk.gray(`    Found existing product in target: ${product.handle}`));
          console.log(chalk.gray(`      Mapped: ${product.id} → ${targetProduct.id}`));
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
        
        // Get and process variant metafields
        const variantMetafields = this.db.getMetafieldsByOwnerGid(variant.id);
        if (variantMetafields && variantMetafields.length > 0) {
          // We'll need to get or predict the target variant GID for reference resolution
          // For now, we'll process metafields without reference resolution as variants don't have IDs yet
          const processedMetafields = await Promise.all(variantMetafields.map(async mf => {
            let value = JSON.parse(mf.value);
            
            // Handle reference types
            if (mf.type && (mf.type.includes('reference') || mf.type.includes('file_reference'))) {
              try {
                // For variant metafields, we can't defer references since we don't have the variant GID yet
                // So we'll try to resolve, and if it fails, we skip the metafield entirely
                // This could be improved in the future by doing a second pass for variant metafields
                
                // Handle list references
                if (mf.type.startsWith('list.') && Array.isArray(value)) {
                  const resolvedValues = [];
                  for (const v of value) {
                    try {
                      const resolved = await this.referenceResolver.resolve(v, {
                        metafield: `${mf.namespace}.${mf.key}`,
                        variantSku: variant.sku,
                        productHandle: product.handle,
                        metafieldType: mf.type
                      });
                      if (resolved !== null) {
                        resolvedValues.push(resolved);
                      }
                    } catch (refError) {
                      // Skip unresolvable references in lists for variants
                      if (verbose) {
                        console.log(chalk.gray(`        Skipping unresolved reference in variant metafield ${mf.namespace}.${mf.key}`));
                      }
                    }
                  }
                  if (resolvedValues.length === 0) {
                    // No references could be resolved, skip this metafield
                    return null;
                  }
                  value = resolvedValues;
                } 
                // Handle single references
                else if (value && value.includes('gid://shopify/')) {
                  try {
                    value = await this.referenceResolver.resolve(value, {
                      metafield: `${mf.namespace}.${mf.key}`,
                      variantSku: variant.sku,
                      productHandle: product.handle,
                      metafieldType: mf.type
                    });
                    if (value === null) {
                      // Reference couldn't be resolved, skip this metafield
                      return null;
                    }
                  } catch (refError) {
                    // For variants, skip metafields with unresolved references instead of failing
                    if (verbose) {
                      console.log(chalk.gray(`        Skipping variant metafield ${mf.namespace}.${mf.key}: unresolved reference`));
                    }
                    // Add a notice about skipped variant metafield
                    if (!notices.some(n => n.includes('Variant metafields with unresolved references'))) {
                      notices.push('Variant metafields with unresolved references were skipped (MediaImage, etc.)');
                    }
                    return null;
                  }
                }
              } catch (error) {
                // Re-throw critical reference errors
                if (error.name === 'SyncError') {
                  throw error;
                }
                // Log and skip other errors
                if (verbose) {
                  OutputFormatter.warning(`    Skipping variant metafield ${mf.namespace}.${mf.key}: ${error.message}`);
                }
                return null;
              }
            }
            
            return {
              namespace: mf.namespace,
              key: mf.key,
              value: value,
              type: mf.type
            };
          }));
          
          const filteredMetafields = processedMetafields.filter(mf => mf !== null);
          if (filteredMetafields.length > 0) {
            variantInput.metafields = filteredMetafields;
            if (verbose) {
              console.log(chalk.gray(`      Variant ${variant.sku || variant.id}: ${filteredMetafields.length} metafields`));
            }
          }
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
      const processedMetafields = await Promise.all(product.metafields.map(async mf => {
        let value = mf.value;
        
        // Translate reference GIDs from source to target
        if (mf.type && mf.type.includes('reference')) {
          try {
            // Get the product's target GID if it exists for deferred tracking
            const productTargetGid = existingMap?.target_gid || product.id;
            
            // Handle list references
            if (mf.type.includes('list.reference')) {
              value = await this.referenceResolver.resolveList(value, {
                metafield: `${mf.namespace}.${mf.key}`,
                productHandle: product.handle,
                metafieldType: mf.type
              }, {
                deferIfMissing: true,
                entityType: 'product',
                entityGid: productTargetGid,
                fieldPath: `metafields.${mf.namespace}.${mf.key}`
              });
              if (value === null) {
                // All references were deferred, skip this metafield for now
                return null;
              }
            } 
            // Handle single references
            else if (value && value.includes('gid://shopify/')) {
              value = await this.referenceResolver.resolve(value, {
                metafield: `${mf.namespace}.${mf.key}`,
                productHandle: product.handle,
                metafieldType: mf.type
              }, {
                deferIfMissing: true,
                entityType: 'product',
                entityGid: productTargetGid,
                fieldPath: `metafields.${mf.namespace}.${mf.key}`
              });
              if (value === null) {
                // Reference was deferred, skip this metafield for now
                return null;
              }
            }
          } catch (error) {
            // Re-throw all reference errors as they're critical
            if (error.name === 'SyncError') {
              throw error;
            }
            // Log and skip other mapping errors
            if (verbose) {
              OutputFormatter.warning(`    Skipping metafield ${mf.namespace}.${mf.key}: ${error.message}`);
            }
            return null;
          }
        }
        
        return {
          namespace: mf.namespace,
          key: mf.key,
          value: value,
          type: mf.type
        };
      }));
      
      const filteredMetafields = processedMetafields.filter(mf => mf !== null); // Filter out null metafields
      
      // Only add metafields if we have any valid ones
      if (filteredMetafields.length > 0) {
        input.metafields = filteredMetafields;
      }
    }
    
    // Add ID for updates
    if (existingMap?.target_gid) {
      input.id = existingMap.target_gid;
    }
    
    // Add any notices from reference resolution
    const resolverNotices = this.referenceResolver.getNotices();
    for (const notice of resolverNotices) {
      if (!notices.includes(notice)) {
        notices.push(notice);
      }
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
    let result;
    
    try {
      result = await this.targetClient.request(batchMutation, {
        variables: batchInputs
      });
    } catch (error) {
      // Return error as part of response for adaptation
      return { 
        results: { created: 0, updated: 0, errors: 0, failed: [] }, 
        response: error 
      };
    }
    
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
          if (verbose) {
            console.log(chalk.gray(`      Created mapping: ${mapping.product.id} → ${productResult.product.id}`));
          }
          results.created++;
          
          // Update any deferred references that were saved with the source product GID
          const deferredRefs = this.db.getDeferredReferencesByEntity(mapping.product.id);
          if (verbose && deferredRefs.length > 0) {
            console.log(chalk.gray(`      Updating ${deferredRefs.length} deferred references:`));
            console.log(chalk.gray(`        Entity GID: ${mapping.product.id} → ${productResult.product.id}`));
          }
          for (const ref of deferredRefs) {
            // Update the entity_gid to the actual created GID
            this.db.deleteDeferredReference(ref.id);
            this.db.saveDeferredReference(
              ref.entity_type,
              productResult.product.id,
              ref.field_path,
              ref.reference_type,
              ref.source_reference_gid,
              ref.metadata
            );
          }
        } else {
          results.updated++;
        }
        
        // Handle publications after successful product creation/update
        await this.applyProductPublications(
          mapping.product,
          productResult.product.id,
          verbose
        );
        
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
    
    return { results, response: result };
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
      const { results } = await this.processBatch([productData], true, []);
      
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
  
  async apply(verbose = false, limit = null) {
    return this.standardApply(async () => {
      // Initialize apply settings
      const { syncedThrough } = await this.initializeApplySettings(verbose, null);
      
      // Check if publications have been synced first
      await this.validatePublicationsSync();
      
      // Initialize adaptive batch manager
      const batchManager = new AdaptiveBatchManager({
        initialBatchSize: 20, // Start conservatively with 20 products
        minBatchSize: 5,
        maxBatchSize: 50, // Limit to 50 to avoid cost exceeded errors
        verbose
      });
      
      if (verbose) {
        console.log(chalk.gray(`    Using adaptive batch sizing (initial: ${batchManager.getBatchSize()})`));
      }
      
      // Initialize counters and state
      const state = this.initializeApplyState(syncedThrough);
      const notices = [];
      
      // Get total count for progress tracking
      let totalProductCount = await this.getProductCount(syncedThrough, verbose);
      
      // If limit is set, cap the total count
      if (limit && totalProductCount > limit) {
        totalProductCount = limit;
        if (verbose) {
          console.log(chalk.gray(`    Limiting to ${limit} products`));
        }
      }
      
      // Process products in pages
      const result = await this.processProductPages(
        syncedThrough,
        batchManager,
        totalProductCount,
        state,
        notices,
        verbose,
        limit
      );
      
      // Add standard notices
      notices.push('Inventory quantities skipped (not yet implemented)');
      
      return {
        created: result.created,
        updated: result.updated,
        errors: result.errors,
        notices: notices
      };
    }, { verbose });
  }
  
  async initializeApplySettings(verbose, batchSize) {
    const cursor = this.db.getCursor('products_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    if (verbose) {
      console.log(chalk.gray('    Using pre-computed mappings from "ms map" command'));
      if (cursor && syncedThrough !== '1970-01-01T00:00:00Z') {
        console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
      }
    }
    
    return { syncedThrough };
  }
  
  initializeApplyState(syncedThrough) {
    return {
      totalCreated: 0,
      totalUpdated: 0,
      totalErrors: 0,
      lastSuccessfulSync: syncedThrough,
      absolutePosition: 0
    };
  }
  
  async getProductCount(syncedThrough, verbose) {
    try {
      const countResult = this.db.db.prepare(`
        SELECT COUNT(*) as count FROM source_products WHERE updated_at > ?
      `).get(syncedThrough);
      const count = countResult.count;
      if (count > 0 && verbose) {
        console.log(chalk.gray(`    ${count} products to process`));
      }
      return count;
    } catch (e) {
      // Count failed, continue without it
      return 0;
    }
  }
  
  async processProductPages(syncedThrough, batchManager, totalProductCount, state, notices, verbose, limit = null) {
    const pageSize = 200; // Fetch enough products to keep pipeline full
    let hasMore = true;
    let processedCount = 0;
    
    while (hasMore) {
      // If limit is set, calculate how many more products we need
      const remainingLimit = limit ? Math.min(limit - processedCount, pageSize) : pageSize;
      if (limit && remainingLimit <= 0) {
        break; // We've reached the limit
      }
      
      const products = this.db.getProductsAfter(state.lastSuccessfulSync, remainingLimit);
      
      if (products.length === 0) {
        hasMore = false;
        break;
      }
      
      // Process products in batches
      const batchResult = await this.processProductBatches(
        products,
        batchManager,
        totalProductCount,
        state,
        notices,
        verbose
      );
      
      // Update processed count
      processedCount += products.length;
      
      // Check if we should stop due to error or limit
      if (batchResult.shouldStop || (limit && processedCount >= limit)) {
        return {
          created: state.totalCreated,
          updated: state.totalUpdated,
          errors: state.totalErrors
        };
      }
      
      // Update cursor after processing all batches
      this.db.setCursor('products_apply', state.lastSuccessfulSync);
      
      if (hasMore && products.length < remainingLimit) {
        hasMore = false;
      }
    }
    
    // Clear progress indicator before showing results
    if (!verbose && totalProductCount > 0) {
      this.clearProgress(verbose);
    }
    
    return {
      created: state.totalCreated,
      updated: state.totalUpdated,
      errors: state.totalErrors
    };
  }
  
  async processProductBatches(products, batchManager, totalProductCount, state, notices, verbose) {
    let i = 0;
    let lastResponse = null;
    
    while (i < products.length) {
      // Get current batch size from manager
      const currentBatchSize = batchManager.getBatchSize();
      const batch = products.slice(i, i + currentBatchSize);
      const batchStartPosition = state.absolutePosition + 1;
      state.absolutePosition += batch.length;
      
      // Update progress
      this.showBatchProgress(batchStartPosition, state.absolutePosition, currentBatchSize, totalProductCount, verbose);
      
      try {
        const { results, response } = await this.processBatch(batch, verbose, notices);
        lastResponse = response;
        
        // Check if the response is actually an error (from our try-catch in processBatch)
        if (response instanceof Error) {
          const isThrottled = response.message?.includes('Throttled') || 
                             response.graphQLErrors?.some(e => e.extensions?.code === 'THROTTLED');
          const isCostExceeded = response.message?.includes('MAX_COST_EXCEEDED') ||
                                response.message?.includes('exceeds the single query max cost limit');
          
          if (isThrottled || isCostExceeded) {
            if (verbose) {
              if (isThrottled) {
                console.log(chalk.yellow(`      ⚠ Throttled! Adapting batch size...`));
              } else {
                console.log(chalk.yellow(`      ⚠ Cost limit exceeded! Reducing batch size...`));
              }
            }
            // Don't increment position or update state - we'll retry this batch
            state.absolutePosition -= batch.length; // Reset position
            
            // Pass error to batch manager for adaptation
            const adaptation = await batchManager.adapt(response);
            
            if (!adaptation.shouldContinue) {
              if (verbose) {
                console.log(chalk.red(`    ❌ Too many consecutive throttles/errors. Stopping.`));
              }
              return { shouldStop: true };
            }
            
            // Continue to retry with new batch size
            continue;
          } else {
            // Other error - handle normally
            throw response;
          }
        } else {
          // Successful response
          // Debug: Log response structure to check for cost metrics
          if (response?.extensions?.cost) {
            const cost = response.extensions.cost;
            
            // Save throttle status to database for monitoring
            const throttleData = {
              batchSize: currentBatchSize,
              apiCost: {
                requested: cost.requestedQueryCost,
                actual: cost.actualQueryCost
              },
              throttleStatus: cost.throttleStatus || null,
              timestamp: new Date().toISOString()
            };
            
            this.db.setSetting('sync.products.throttleStatus', JSON.stringify(throttleData.throttleStatus));
            this.db.setSetting('sync.products.apiCost', JSON.stringify(throttleData.apiCost));
            this.db.setSetting('sync.products.batchSize', currentBatchSize);
            this.db.setSetting('sync.products.lastUpdate', throttleData.timestamp);
            
            if (verbose) {
              console.log(chalk.gray(`      API cost: requested=${cost.requestedQueryCost}, actual=${cost.actualQueryCost}`));
              if (cost.throttleStatus) {
                const percent = Math.round((cost.throttleStatus.currentlyAvailable / cost.throttleStatus.maximumAvailable) * 100);
                console.log(chalk.gray(`      Throttle status: ${percent}% capacity available`));
              }
            }
          }
          
          state.totalCreated += results.created;
          state.totalUpdated += results.updated;
          
          // Handle errors
          if (results.failed.length > 0) {
            state.totalErrors += results.failed.length;
            this.handleBatchError(results.failed[0], state.lastSuccessfulSync);
            return { shouldStop: true };
          }
          
          // Update last successful sync to the last product in the batch
          state.lastSuccessfulSync = batch[batch.length - 1].updated_at;
        }
        
      } catch (error) {
        // Check if it's a throttle or cost error
        const isThrottled = error.message?.includes('Throttled') || 
                           error.graphQLErrors?.some(e => e.extensions?.code === 'THROTTLED');
        const isCostExceeded = error.message?.includes('MAX_COST_EXCEEDED') ||
                              error.message?.includes('exceeds the single query max cost limit');
        
        if (isThrottled || isCostExceeded) {
          if (verbose) {
            if (isThrottled) {
              console.log(chalk.yellow(`      ⚠ Throttled! Adapting batch size...`));
            } else {
              console.log(chalk.yellow(`      ⚠ Cost limit exceeded! Reducing batch size...`));
            }
          }
          
          // Pass error to batch manager for adaptation
          lastResponse = error;
          
          // Don't increment error count for throttles, we'll retry
          // Don't return shouldStop, let the adaptation handle it
        } else {
          // Regular error, handle normally
          state.totalErrors++;
          this.handleBatchException(error, batch, state.lastSuccessfulSync);
          return { shouldStop: true };
        }
      }
      
      // Adapt batch size based on successful API response
      if (lastResponse && !(lastResponse instanceof Error)) {
        const adaptation = await batchManager.adapt(lastResponse);
        
        // Even on success, check if we should scale up/down based on capacity
        if (verbose && adaptation.nextBatchSize !== batchManager.getBatchSize()) {
          console.log(chalk.gray(`      Batch size adjusted to ${adaptation.nextBatchSize}`));
        }
      }
      
      // Move to next batch
      i += currentBatchSize;
      
      // Small delay between batches
      if (i < products.length) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    
    return { shouldStop: false };
  }
  
  showBatchProgress(startPos, endPos, batchSize, totalCount, verbose) {
    if (!verbose && totalCount > 0) {
      this.updateProgress(endPos, totalCount, verbose);
    }
    
    if (verbose) {
      const batchInfo = totalCount > 0
        ? `products ${startPos}-${endPos} of ${totalCount} (batch size: ${batchSize})`
        : `products ${startPos}-${endPos} (batch size: ${batchSize})`;
      console.log(chalk.gray(`    Processing ${batchInfo}`));
    }
  }
  
  handleBatchError(firstError, lastSuccessfulSync) {
    console.error(chalk.red(`\n❌ Error processing product: ${firstError.product.handle}`));
    console.error(chalk.red(`   Error message: ${firstError.errors.map(e => e.message).join(', ')}`));
    
    // Output detailed product information for debugging
    console.log(chalk.yellow('\n📋 Product Details:'));
    console.log(chalk.gray(`   Handle: ${firstError.product.handle}`));
    console.log(chalk.gray(`   Title: ${firstError.product.title}`));
    console.log(chalk.gray(`   Source GID: ${firstError.product.id}`));
    console.log(chalk.gray(`   Updated at: ${firstError.product.updated_at}`));
    
    this.showErrorRecoveryMessage(lastSuccessfulSync);
  }
  
  handleBatchException(error, batch, lastSuccessfulSync) {
    handleError(
      error instanceof SyncError ? error : new SyncError(`Batch processing failed: ${error.message}`, { batch }),
      'BATCH_PROCESS',
      batch[0],
      false // Don't exit, we handle it here
    );
    
    this.showErrorRecoveryMessage(lastSuccessfulSync);
  }
  
  showErrorRecoveryMessage(lastSuccessfulSync) {
    console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
    console.log(chalk.cyan('   metasync sync apply'));
    
    if (lastSuccessfulSync && lastSuccessfulSync !== '1970-01-01T00:00:00Z') {
      this.db.setCursor('products_apply', lastSuccessfulSync);
      console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
    }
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
  
  async validatePublicationsSync() {
    // Check if any products in the source have publications
    const productsWithPublications = this.db.db.prepare(`
      SELECT COUNT(*) as count FROM source_products 
      WHERE json LIKE '%resourcePublicationsV2%' 
      AND json LIKE '%"isPublished":true%'
    `).get();
    
    if (productsWithPublications.count === 0) {
      // No products have publications, so no validation needed
      return;
    }
    
    // Check if we have any publication mappings
    const publicationMappings = this.db.db.prepare(`
      SELECT COUNT(*) as count FROM id_maps 
      WHERE resource_type = 'publication'
    `).get();
    
    if (publicationMappings.count === 0) {
      throw new UserWorkflowError(`Publications must be synced before products.
        
Found ${productsWithPublications.count} products with publications, but no publication mappings exist.

Please run: metasync sync --publications first`);
    }
  }

  async applyProductPublications(sourceProduct, targetProductId, verbose = false) {
    // Get publication data from product JSON
    const productData = typeof sourceProduct === 'string' ? 
      JSON.parse(sourceProduct) : sourceProduct;
    
    if (!productData.resourcePublicationsV2 || 
        !productData.resourcePublicationsV2.edges || 
        productData.resourcePublicationsV2.edges.length === 0) {
      return; // No publications to apply
    }
    
    // Get publication mapping
    if (!this.publicationMapping) {
      this.publicationMapping = this.publicationsApply.getPublicationMapping();
    }
    
    if (this.publicationMapping.size === 0) {
      if (verbose) {
        console.log(chalk.gray('        No publication mappings available'));
      }
      return;
    }
    
    // Process each publication
    for (const edge of productData.resourcePublicationsV2.edges) {
      const pub = edge.node;
      
      if (!pub.isPublished) {
        continue; // Skip unpublished
      }
      
      const targetPublicationId = this.publicationMapping.get(pub.publication.id);
      
      if (!targetPublicationId) {
        if (verbose) {
          console.log(chalk.gray(`        No mapping for publication: ${pub.publication.name}`));
        }
        continue;
      }
      
      try {
        const mutation = `
          mutation PublishProduct($id: ID!, $input: [PublicationInput!]!) {
            publishablePublish(id: $id, input: $input) {
              publishable {
                ... on Product {
                  id
                  handle
                }
              }
              userErrors {
                field
                message
              }
            }
          }
        `;
        
        const variables = {
          id: targetProductId,
          input: [{
            publicationId: targetPublicationId,
            publishDate: pub.publishDate
          }]
        };
        
        const response = await this.targetClient.request(mutation, { variables });
        
        if (response.data.publishablePublish.userErrors?.length > 0) {
          if (verbose) {
            const errors = response.data.publishablePublish.userErrors;
            console.log(chalk.yellow(`        Failed to publish to ${pub.publication.name}: ${errors[0].message}`));
          }
        } else if (verbose) {
          console.log(chalk.gray(`        Published to: ${pub.publication.name}`));
        }
        
      } catch (error) {
        if (verbose) {
          console.log(chalk.yellow(`        Error publishing to ${pub.publication.name}: ${error.message}`));
        }
      }
    }
  }
}