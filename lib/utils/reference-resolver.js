import chalk from 'chalk';
import { SyncError } from './error-types.js';

/**
 * Resolves references between source and target stores during the apply phase
 * Handles checking mappings, querying target store, and creating new mappings
 */
export class ReferenceResolver {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.verbose = options.verbose || false;
    
    // Caches to avoid repeated API calls
    this.productHandleCache = new Map();
    this.collectionHandleCache = new Map();
    this.notices = [];
  }
  
  /**
   * Main method to resolve any reference with smart checking
   * @param {string} sourceGid - The source store GID
   * @param {object} context - Optional context for better error messages
   * @param {object} options - Options for resolution
   * @param {boolean} options.deferIfMissing - Whether to defer unresolvable references
   * @param {string} options.entityType - Type of entity being processed (for deferred tracking)
   * @param {string} options.entityGid - GID of entity being processed (for deferred tracking)
   * @param {string} options.fieldPath - Field path being resolved (for deferred tracking)
   * @returns {string|null} The target store GID or null if deferred
   * @throws {SyncError} If reference cannot be resolved and deferIfMissing is false
   */
  async resolve(sourceGid, context = {}, options = {}) {
    if (!sourceGid || !sourceGid.includes('gid://shopify/')) {
      return sourceGid; // Not a GID, return as-is
    }
    
    // Extract resource type from GID
    const gidMatch = sourceGid.match(/gid:\/\/shopify\/(\w+)\/(\d+)/);
    if (!gidMatch) return sourceGid;
    
    const resourceType = gidMatch[1];
    const resourceTypeLower = resourceType.toLowerCase();
    
    // Step 1: Check existing mapping
    const existingMapping = this.db.getIdMap(resourceTypeLower, sourceGid);
    if (existingMapping?.target_gid) {
      if (this.verbose) {
        console.log(chalk.gray(`      Resolved ${resourceTypeLower} via existing mapping: ${sourceGid} → ${existingMapping.target_gid}`));
      }
      return existingMapping.target_gid;
    }
    
    // Step 2: Try to find in target store and create mapping
    let targetGid = null;
    
    switch (resourceType) {
      case 'Product':
        targetGid = await this.resolveProduct(sourceGid);
        break;
        
      case 'Collection':
        targetGid = await this.resolveCollection(sourceGid);
        break;
        
      case 'Metaobject':
        targetGid = await this.resolveMetaobject(sourceGid);
        break;
        
      case 'MediaImage':
      case 'GenericFile':
      case 'Video':
        targetGid = await this.resolveFile(sourceGid);
        break;
        
      case 'ProductVariant':
        targetGid = await this.resolveVariant(sourceGid, context);
        break;
        
      case 'Company':
        // Companies cannot be mapped between stores
        this.notices.push('Company reference metafields skipped (not yet implemented)');
        if (this.verbose) {
          console.log(chalk.yellow(`      Skipping Company reference (cannot be mapped between stores)`));
        }
        return null;
        
      default:
        // Unknown reference type
        if (this.verbose) {
          console.log(chalk.yellow(`      Skipping ${resourceType} reference (type not supported)`));
        }
        return null;
    }
    
    if (targetGid) {
      return targetGid;
    }
    
    // Step 3: Reference cannot be resolved - handle based on options
    if (options.deferIfMissing) {
      // Save to deferred references table
      this.db.saveDeferredReference(
        options.entityType,
        options.entityGid,
        options.fieldPath,
        resourceType,
        sourceGid,
        context
      );
      
      if (this.verbose) {
        console.log(chalk.yellow(`      Deferring ${resourceType} reference for later resolution`));
      }
      
      return null; // Return null to indicate deferred
    }
    
    // If not deferring, throw error as before
    throw new SyncError(
      `${resourceType} reference not found in target store`,
      {
        resourceType,
        sourceGid,
        context,
        message: `${resourceType} '${sourceGid}' must be synced before it can be referenced. Run 'metasync sync ${resourceTypeLower}s' first.`
      }
    );
  }
  
  /**
   * Resolve a list of references
   * @param {string} jsonValue - JSON string array of GIDs
   * @param {object} context - Optional context
   * @param {object} options - Options for resolution (passed to resolve method)
   * @returns {string|null} JSON string of resolved GIDs or null if all deferred
   */
  async resolveList(jsonValue, context = {}, options = {}) {
    try {
      const refs = JSON.parse(jsonValue);
      if (!Array.isArray(refs)) return jsonValue;
      
      const resolvedRefs = [];
      let hasDeferredRefs = false;
      
      for (const ref of refs) {
        const resolved = await this.resolve(ref, context, options);
        if (resolved && resolved !== null) {
          resolvedRefs.push(resolved);
        } else if (resolved === null && options.deferIfMissing) {
          // Reference was deferred
          hasDeferredRefs = true;
        }
      }
      
      // If all references were deferred, return null to indicate field should be skipped
      if (hasDeferredRefs && resolvedRefs.length === 0) {
        return null;
      }
      
      return JSON.stringify(resolvedRefs);
    } catch (error) {
      if (error instanceof SyntaxError) {
        // Not valid JSON, return as-is
        return jsonValue;
      }
      throw error;
    }
  }
  
  /**
   * Query for a resource in the target store by GID
   * @param {string} targetGid - The target store GID
   * @param {string} resourceType - The resource type (e.g., 'productVariant', 'product')
   * @returns {object|null} The resource data from the target store
   */
  async getTargetResource(targetGid, resourceType) {
    const queries = {
      productVariant: `
        query GetVariant($id: ID!) {
          productVariant(id: $id) {
            id
            title
            sku
            product {
              id
              title
              handle
            }
          }
        }
      `,
      product: `
        query GetProduct($id: ID!) {
          product(id: $id) {
            id
            title
            handle
            vendor
            productType
          }
        }
      `,
      collection: `
        query GetCollection($id: ID!) {
          collection(id: $id) {
            id
            title
            handle
          }
        }
      `,
      metaobject: `
        query GetMetaobject($id: ID!) {
          metaobject(id: $id) {
            id
            type
            handle
            fields {
              key
              value
            }
          }
        }
      `
    };
    
    const query = queries[resourceType];
    if (!query) {
      throw new Error(`Unsupported resource type: ${resourceType}`);
    }
    
    try {
      const response = await this.targetClient.request(query, {
        variables: { id: targetGid }
      });
      
      return response.data[resourceType];
    } catch (error) {
      console.log(chalk.yellow(`Failed to fetch ${resourceType} ${targetGid} from target: ${error.message}`));
      return null;
    }
  }
  
  /**
   * Resolve a product reference by checking if it exists in target
   */
  async resolveProduct(sourceGid) {
    // Get source product to find its handle
    const sourceProduct = this.db.getSourceProductById(sourceGid);
    if (!sourceProduct) {
      return null; // Source product not found in database
    }
    
    const handle = sourceProduct.handle;
    
    // Check cache first
    if (this.productHandleCache.has(handle)) {
      const cached = this.productHandleCache.get(handle);
      if (cached) {
        // Create mapping and return
        this.db.setIdMap('product', sourceGid, cached.id, handle);
        if (this.verbose) {
          console.log(chalk.gray(`      Found product in target by handle: ${handle}`));
        }
        return cached.id;
      }
      return null; // Cached as not existing
    }
    
    // Query target store
    try {
      const query = `
        query GetProductByHandle($handle: String!) {
          productByHandle(handle: $handle) {
            id
            handle
          }
        }
      `;
      
      const response = await this.targetClient.request(query, {
        variables: { handle }
      });
      
      const product = response.data.productByHandle;
      this.productHandleCache.set(handle, product);
      
      if (product) {
        // Create mapping
        this.db.setIdMap('product', sourceGid, product.id, handle);
        if (this.verbose) {
          console.log(chalk.gray(`      Found product in target by handle: ${handle}`));
        }
        return product.id;
      }
    } catch (error) {
      this.productHandleCache.set(handle, null);
    }
    
    return null;
  }
  
  /**
   * Resolve a collection reference by checking if it exists in target
   */
  async resolveCollection(sourceGid) {
    // Get source collection to find its handle
    const sourceCollection = this.db.getSourceCollectionById(sourceGid);
    if (!sourceCollection) {
      return null;
    }
    
    const handle = sourceCollection.handle;
    
    // Check cache first
    if (this.collectionHandleCache.has(handle)) {
      const cached = this.collectionHandleCache.get(handle);
      if (cached) {
        this.db.setIdMap('collection', sourceGid, cached.id, handle);
        if (this.verbose) {
          console.log(chalk.gray(`      Found collection in target by handle: ${handle}`));
        }
        return cached.id;
      }
      return null;
    }
    
    // Query target store
    try {
      const query = `
        query GetCollectionByHandle($handle: String!) {
          collectionByHandle(handle: $handle) {
            id
            handle
          }
        }
      `;
      
      const response = await this.targetClient.request(query, {
        variables: { handle }
      });
      
      const collection = response.data.collectionByHandle;
      this.collectionHandleCache.set(handle, collection);
      
      if (collection) {
        this.db.setIdMap('collection', sourceGid, collection.id, handle);
        if (this.verbose) {
          console.log(chalk.gray(`      Found collection in target by handle: ${handle}`));
        }
        return collection.id;
      }
    } catch (error) {
      this.collectionHandleCache.set(handle, null);
    }
    
    return null;
  }
  
  /**
   * Resolve a metaobject reference
   */
  async resolveMetaobject(sourceGid) {
    // For now, just check mapping - metaobjects don't have a simple handle lookup
    const mapping = this.db.getIdMap('metaobject', sourceGid);
    return mapping?.target_gid || null;
  }
  
  /**
   * Resolve a file reference
   */
  async resolveFile(sourceGid) {
    // Files don't have handles, just check mapping
    const mapping = this.db.getIdMap('file', sourceGid);
    return mapping?.target_gid || null;
  }
  
  /**
   * Resolve a variant reference
   */
  async resolveVariant(sourceGid, context = {}) {
    // First try direct mapping
    let mapping = this.db.getIdMap('variant', sourceGid);
    
    // If no direct mapping, try composite key
    if (!mapping) {
      const sourceVariant = this.db.getSourceVariantWithProduct(sourceGid);
      if (sourceVariant) {
        const opts = sourceVariant.selectedOptions || [];
        const compositeKey = `${sourceVariant.product_handle}::${opts[0]?.value || ''}::${opts[1]?.value || ''}::${opts[2]?.value || ''}`;
        
        const auxMapping = this.db.db.prepare(`
          SELECT * FROM id_maps 
          WHERE resource_type = 'variant' AND aux_key = ?
        `).get(compositeKey);
        
        if (auxMapping) {
          // Cache the mapping for future use
          this.db.setIdMap('variant', sourceGid, auxMapping.target_gid, compositeKey);
          mapping = auxMapping;
          if (this.verbose) {
            console.log(chalk.gray(`      Found variant mapping via composite key`));
          }
        }
      }
    }
    
    if (mapping?.target_gid) {
      if (this.verbose) {
        console.log(chalk.gray(`      Resolved variant: ${sourceGid} → ${mapping.target_gid}`));
      }
      return mapping.target_gid;
    }
    
    // Variant not found - this is typically an error
    return null;
  }
  
  /**
   * Get notices collected during resolution
   */
  getNotices() {
    return [...new Set(this.notices)];
  }
  
  
  /**
   * Extract resource type from a GID
   * @param {string} gid - The GID (e.g., gid://shopify/Product/123)
   * @returns {string} The resource type (e.g., 'product')
   */
  getResourceTypeFromGid(gid) {
    const match = gid.match(/gid:\/\/shopify\/(\w+)\//);
    if (!match) {
      throw new Error(`Invalid GID format: ${gid}`);
    }
    return match[1].toLowerCase();
  }
  
  /**
   * Convert GID resource type to GraphQL field name
   * @param {string} type - The type from GID (e.g., 'ProductVariant')
   * @returns {string} The GraphQL field name (e.g., 'productVariant')
   */
  gidToResourceType(type) {
    // Convert Product -> product, ProductVariant -> productVariant
    return type.charAt(0).toLowerCase() + type.slice(1);
  }
}