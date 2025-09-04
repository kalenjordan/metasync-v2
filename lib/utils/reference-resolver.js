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
    this.notices = [];
    
    // Registry of resource resolvers
    this.resolvers = {
      'Product': this.resolveProduct.bind(this),
      'Collection': this.resolveCollection.bind(this),
      'Metaobject': this.resolveMetaobject.bind(this),
      'MediaImage': this.resolveFile.bind(this),
      'GenericFile': this.resolveFile.bind(this),
      'Video': this.resolveFile.bind(this),
      'ProductVariant': this.resolveVariant.bind(this),
      'Company': this.resolveCompany.bind(this)
    };
    
    // Registry of unsupported types
    this.unsupportedTypes = new Set(['Company', 'Page', 'Blog', 'Article']);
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
    // Step 1: Validation pipeline
    const validationResult = this.validateInput(sourceGid);
    if (!validationResult.isValid) {
      return validationResult.value;
    }
    
    // Step 2: Resource info extraction
    const resourceInfo = this.extractResourceInfo(sourceGid);
    if (!resourceInfo.resourceType) return sourceGid;
    
    // Step 3: Resolution pipeline
    return await this.executeResolutionPipeline(sourceGid, resourceInfo, context, options);
  }
  
  validateInput(sourceGid) {
    if (!this.isValidGid(sourceGid)) {
      return { isValid: false, value: sourceGid }; // Not a GID, return as-is
    }
    return { isValid: true };
  }
  
  async executeResolutionPipeline(sourceGid, resourceInfo, context, options) {
    const { resourceType, resourceTypeLower } = resourceInfo;
    
    // Pipeline step 1: Check existing mapping
    const existingMapping = await this.checkExistingMapping(resourceTypeLower, sourceGid);
    if (existingMapping) return existingMapping;
    
    // Pipeline step 2: Check type support
    const typeCheckResult = this.checkTypeSupport(resourceType);
    if (typeCheckResult.handled) return typeCheckResult.value;
    
    // Pipeline step 3: Resolve via specific resolver
    const resolverResult = await this.executeSpecificResolver(resourceType, sourceGid, context);
    if (resolverResult) return resolverResult;
    
    // Pipeline step 4: Handle unresolved reference
    return this.handleUnresolvedReference(
      resourceType, 
      resourceTypeLower, 
      sourceGid, 
      context, 
      options
    );
  }
  
  checkTypeSupport(resourceType) {
    if (this.unsupportedTypes.has(resourceType)) {
      return { handled: true, value: this.handleUnsupportedType(resourceType) };
    }
    return { handled: false };
  }
  
  async executeSpecificResolver(resourceType, sourceGid, context) {
    const resolver = this.resolvers[resourceType];
    if (!resolver) {
      return this.handleUnknownType(resourceType);
    }
    
    return await resolver(sourceGid, context);
  }
  
  isValidGid(sourceGid) {
    return sourceGid && sourceGid.includes('gid://shopify/');
  }
  
  extractResourceInfo(sourceGid) {
    const gidMatch = sourceGid.match(/gid:\/\/shopify\/(\w+)\/(\d+)/);
    if (!gidMatch) return {};
    
    return {
      resourceType: gidMatch[1],
      resourceTypeLower: gidMatch[1].toLowerCase(),
      resourceId: gidMatch[2]
    };
  }
  
  async checkExistingMapping(resourceTypeLower, sourceGid) {
    const existingMapping = this.db.getIdMap(resourceTypeLower, sourceGid);
    if (existingMapping?.target_gid) {
      if (this.verbose) {
        console.log(chalk.gray(
          `      Resolved ${resourceTypeLower} via existing mapping: ${sourceGid} → ${existingMapping.target_gid}`
        ));
      }
      return existingMapping.target_gid;
    }
    return null;
  }
  
  handleUnsupportedType(resourceType) {
    this.notices.push(`${resourceType} reference metafields skipped (not yet implemented)`);
    if (this.verbose) {
      console.log(chalk.yellow(
        `      Skipping ${resourceType} reference (cannot be mapped between stores)`
      ));
    }
    return null;
  }
  
  handleUnknownType(resourceType) {
    if (this.verbose) {
      console.log(chalk.yellow(
        `      Skipping ${resourceType} reference (type not supported)`
      ));
    }
    return null;
  }
  
  async handleUnresolvedReference(resourceType, resourceTypeLower, sourceGid, context, options) {
    if (options.deferIfMissing) {
      // Use original field type to preserve list information, fallback to metafield type or GID resource type
      const referenceType = context.fieldType || context.metafieldType || resourceType;
      
      // Save to deferred references table
      this.db.saveDeferredReference(
        options.entityType,
        options.entityGid,
        options.fieldPath,
        referenceType,
        sourceGid,
        context
      );
      
      if (this.verbose) {
        console.log(chalk.yellow(
          `      Deferring ${resourceType} reference for later resolution`
        ));
        console.log(chalk.gray(
          `        Entity: ${options.entityType} ${options.entityGid}, Field: ${options.fieldPath}`
        ));
      }
      
      return null; // Return null to indicate deferred
    }
    
    // If not deferring, throw error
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
   * Resolve a product reference using database mapping only
   */
  async resolveProduct(sourceGid) {
    // Only use database mapping - no target store queries during apply
    // This keeps the database as the source of truth and improves performance
    return null; // Let the main resolve method handle database lookup
  }
  
  /**
   * Resolve a Company reference (currently unsupported)
   */
  async resolveCompany(sourceGid) {
    // Companies cannot be mapped between stores
    return null;
  }
  
  /**
   * Resolve a collection reference using database mapping only
   */
  async resolveCollection(sourceGid) {
    // Only use database mapping - no target store queries during apply
    // This keeps the database as the source of truth and improves performance
    return null; // Let the main resolve method handle database lookup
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