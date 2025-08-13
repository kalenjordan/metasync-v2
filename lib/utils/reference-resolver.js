import chalk from 'chalk';

/**
 * Resolves references between source and target stores
 * Uses the database ID mappings to translate between source and target GIDs
 */
export class ReferenceResolver {
  constructor(database, sourceClient, targetClient) {
    this.db = database;
    this.sourceClient = sourceClient;
    this.targetClient = targetClient;
  }
  
  /**
   * Resolve a source GID to its corresponding target GID using database mappings
   * @param {string} sourceGid - The source store GID (e.g., gid://shopify/Product/123)
   * @returns {string|null} The target store GID, or null if not mapped
   */
  resolveSourceToTarget(sourceGid) {
    // Extract the resource type from the GID
    const resourceType = this.getResourceTypeFromGid(sourceGid);
    
    // Look up the mapping
    const mapping = this.db.getIdMap(resourceType, sourceGid);
    
    return mapping?.target_gid || null;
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
   * Query for a resource in the source store by GID
   * @param {string} sourceGid - The source store GID
   * @param {string} resourceType - The resource type
   * @returns {object|null} The resource data from the source store
   */
  async getSourceResource(sourceGid, resourceType) {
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
      `
    };
    
    const query = queries[resourceType];
    if (!query) {
      throw new Error(`Unsupported resource type: ${resourceType}`);
    }
    
    try {
      const response = await this.sourceClient.request(query, {
        variables: { id: sourceGid }
      });
      
      return response.data[resourceType];
    } catch (error) {
      console.log(chalk.yellow(`Failed to fetch ${resourceType} ${sourceGid} from source: ${error.message}`));
      return null;
    }
  }
  
  /**
   * Resolve a reference from source to target and fetch the target resource
   * @param {string} sourceGid - The source GID to resolve
   * @returns {object} Object with targetGid and targetResource
   */
  async resolveAndFetchFromTarget(sourceGid) {
    // First resolve the source GID to target GID
    const targetGid = this.resolveSourceToTarget(sourceGid);
    
    if (!targetGid) {
      return { targetGid: null, targetResource: null };
    }
    
    // Extract resource type and fetch from target
    const resourceType = this.getResourceTypeFromGid(sourceGid);
    const targetResource = await this.getTargetResource(targetGid, this.gidToResourceType(resourceType));
    
    return { targetGid, targetResource };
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