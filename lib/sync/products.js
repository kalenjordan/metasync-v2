import chalk from 'chalk';
import { LocationBatchResolver } from '../dependencies/locationBatchResolver.js';
import { generateBatchProductSetMutation } from '../graphql/productMutations.js';

export class ProductSync {
  constructor(sourceClient, targetClient, database) {
    this.sourceClient = sourceClient;
    this.targetClient = targetClient;
    this.db = database;
    this.locationResolver = new LocationBatchResolver(sourceClient, targetClient);
  }
  
  async syncProducts(verbose = false) {
    const cursor = this.db.getCursor('products_sync');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.cyan('Syncing products to target...'));
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    let totalSynced = 0;
    let totalErrors = 0;
    let lastSuccessfulSync = syncedThrough;
    
    const pageSize = 100;
    let hasMore = true;
    
    while (hasMore) {
      const products = this.db.getProductsAfter(lastSuccessfulSync, pageSize);
      
      if (products.length === 0) {
        hasMore = false;
        break;
      }
      
      console.log(chalk.gray(`  Processing page of ${products.length} products...`));
      
      const pageRefs = await this.collectPageReferences(products);
      console.log(chalk.gray(`    Collected ${pageRefs.products.size} product refs, ${pageRefs.collections.size} collection refs`));
      
      const resolvedRefs = await this.preflightResolveReferences(pageRefs);
      
      if (!resolvedRefs) {
        console.log(chalk.red('    Failed to resolve all dependencies, stopping'));
        break;
      }
      
      const transformedProducts = await this.transformProducts(products, resolvedRefs);
      
      const batchResults = await this.syncBatch(transformedProducts, verbose);
      
      let pageMaxUpdatedAt = lastSuccessfulSync;
      let allSuccessful = true;
      
      for (let i = 0; i < products.length; i++) {
        const product = products[i];
        const result = batchResults[i];
        
        if (result.error) {
          console.error(chalk.red(`    Failed: ${product.title} - ${result.error}`));
          totalErrors++;
          allSuccessful = false;
          break;
        } else {
          if (result.created) {
            this.db.setIdMap('product', product.id, result.id, product.handle);
            
            if (product.variants?.edges) {
              for (const edge of product.variants.edges) {
                const variant = edge.node;
                const targetVariant = result.variants?.find(v => v.sku === variant.sku);
                if (targetVariant) {
                  const auxKey = variant.sku ? `SKU:${variant.sku}` : 
                    `OPT:${variant.selectedOptions?.map(o => o.value).join('|')}`;
                  this.db.setIdMap('variant', variant.id, targetVariant.id, null, auxKey);
                }
              }
            }
          }
          
          totalSynced++;
          pageMaxUpdatedAt = product.updatedAt;
          
          if (verbose) {
            console.log(chalk.gray(`    ${result.created ? 'Created' : 'Updated'}: ${product.title}`));
          }
        }
      }
      
      if (allSuccessful && pageMaxUpdatedAt > lastSuccessfulSync) {
        lastSuccessfulSync = pageMaxUpdatedAt;
        this.db.setCursor('products_sync', lastSuccessfulSync);
      } else if (!allSuccessful) {
        console.log(chalk.yellow('  Stopping due to error - will resume from last successful sync'));
        break;
      }
      
      if (products.length < pageSize) {
        hasMore = false;
      }
    }
    
    console.log(chalk.green(`  ✓ Synced ${totalSynced} products`));
    if (totalErrors > 0) {
      console.log(chalk.red(`  ✗ Failed ${totalErrors} products`));
    }
    
    return {
      synced: totalSynced,
      errors: totalErrors
    };
  }
  
  async collectPageReferences(products) {
    const refs = {
      products: new Set(),
      collections: new Set(),
      variants: new Set(),
      locations: new Set()
    };
    
    for (const product of products) {
      if (product.variants?.edges) {
        for (const edge of product.variants.edges) {
          const variant = edge.node;
          if (variant.inventoryItem?.inventoryLevels?.edges) {
            for (const levelEdge of variant.inventoryItem.inventoryLevels.edges) {
              if (levelEdge.node.location?.name) {
                refs.locations.add(levelEdge.node.location.name);
              }
            }
          }
        }
      }
    }
    
    return refs;
  }
  
  async preflightResolveReferences(refs) {
    const resolved = {
      products: new Map(),
      collections: new Map(),
      variants: new Map(),
      locations: new Map()
    };
    
    for (const productHandle of refs.products) {
      let mapping = this.db.getIdMapByHandle('product', productHandle);
      
      if (!mapping) {
        const sourceProduct = this.db.getSourceProduct(productHandle);
        if (!sourceProduct) {
          console.warn(chalk.yellow(`    Warning: Product ${productHandle} not found in source snapshot`));
          continue;
        }
        
        console.log(chalk.gray(`    Creating dependency product: ${productHandle}`));
        return null;
      }
      
      resolved.products.set(productHandle, mapping.target_gid);
    }
    
    for (const collectionHandle of refs.collections) {
      let mapping = this.db.getIdMapByHandle('collection', collectionHandle);
      
      if (!mapping) {
        const sourceCollection = this.db.getSourceCollection(collectionHandle);
        if (!sourceCollection) {
          console.warn(chalk.yellow(`    Warning: Collection ${collectionHandle} not found in source snapshot`));
          continue;
        }
        
        console.log(chalk.gray(`    Need to create collection dependency: ${collectionHandle}`));
        return null;
      }
      
      resolved.collections.set(collectionHandle, mapping.target_gid);
    }
    
    if (refs.locations.size > 0) {
      const locationDeps = [...refs.locations];
      const locationMap = await this.locationResolver.resolveAll(locationDeps);
      
      for (const [name, location] of locationMap) {
        resolved.locations.set(name, location.id);
      }
    }
    
    return resolved;
  }
  
  async transformProducts(products, resolvedRefs) {
    const transformed = [];
    
    for (const product of products) {
      const existingMap = this.db.getIdMapByHandle('product', product.handle);
      
      const metasyncTag = 'metasync';
      const existingTags = product.tags || [];
      const tagsArray = Array.isArray(existingTags) ? existingTags : existingTags.split(',').map(t => t.trim());
      
      if (!tagsArray.includes(metasyncTag)) {
        tagsArray.push(metasyncTag);
      }
      
      const transformedProduct = {
        id: existingMap?.target_gid || undefined,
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
        transformedProduct.productOptions = product.options.map(opt => ({
          name: opt.name,
          position: opt.position,
          values: opt.values.map(v => ({ name: v }))
        }));
      }
      
      if (product.variants?.edges?.length > 0) {
        transformedProduct.variants = product.variants.edges.map(edge => {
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
            
            if (quantities && quantities.quantity > 0 && level.location?.name) {
              const locationId = resolvedRefs.locations.get(level.location.name);
              if (locationId) {
                variantData.inventoryQuantities = [{
                  locationId: locationId,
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
        transformedProduct.files = product.images.edges.slice(0, 5).map(edge => ({
          originalSource: edge.node.originalSrc,
          alt: edge.node.altText,
          contentType: 'IMAGE'
        }));
      }
      
      transformed.push(transformedProduct);
    }
    
    return transformed;
  }
  
  async syncBatch(products, verbose) {
    const results = [];
    const BATCH_SIZE = 10;
    const chunks = this.chunk(products, BATCH_SIZE);
    
    for (const chunk of chunks) {
      try {
        const mutation = generateBatchProductSetMutation(chunk.length);
        const variables = {};
        
        chunk.forEach((product, index) => {
          variables[`input${index}`] = product;
        });
        
        const response = await this.targetClient.request(mutation, { variables });
        
        chunk.forEach((product, index) => {
          const resultKey = `product${index}`;
          const productResult = response.data[resultKey];
          
          if (productResult.userErrors?.length > 0) {
            const errors = productResult.userErrors.map(e => e.message).join(', ');
            results.push({ error: errors });
          } else {
            results.push({
              created: !product.id,
              id: productResult.product.id,
              variants: productResult.product.variants?.edges?.map(e => ({
                id: e.node.id,
                sku: e.node.sku
              }))
            });
          }
        });
      } catch (error) {
        chunk.forEach(() => {
          results.push({ error: error.message });
        });
      }
    }
    
    return results;
  }
  
  chunk(array, size) {
    const chunks = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }
}