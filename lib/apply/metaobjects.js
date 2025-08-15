import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { handleError, SyncError } from '../utils/error-handler.js';

const CREATE_METAOBJECT = `
  mutation CreateMetaobject($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject {
        id
        handle
        type
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_METAOBJECT = `
  mutation UpdateMetaobject($id: ID!, $metaobject: MetaobjectUpdateInput!) {
    metaobjectUpdate(id: $id, metaobject: $metaobject) {
      metaobject {
        id
        handle
        type
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const GET_METAOBJECTS = `
  query GetMetaobjects($type: String!, $first: Int!, $after: String) {
    metaobjects(type: $type, first: $first, after: $after) {
      edges {
        node {
          id
          handle
          type
          fields {
            key
            value
            type
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export class MetaobjectsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'metaobjects');
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  // Map a single reference GID to its target equivalent
  mapSingleReference(resourceType, sourceGid) {
    const mapping = this.db.getIdMap(resourceType, sourceGid);
    return mapping?.target_gid || null;
  }

  // Handle file reference mapping with error on missing reference
  handleFileReference(field, value) {
    if (!value?.includes('gid://shopify/')) {
      return value;
    }

    const mappedGid = this.mapSingleReference('file', value);
    if (mappedGid) {
      return mappedGid;
    }

    throw new SyncError(
      `File reference not found in target store`,
      {
        field: field.key,
        fieldType: field.type,
        sourceGid: value,
        message: `File '${value}' must be synced before metaobjects. Run 'metasync sync files' first.`
      }
    );
  }

  // Handle single reference mapping with null on missing reference
  handleSingleReference(resourceType, value, isRequired = true) {
    const resourcePrefix = this.getResourcePrefix(resourceType);
    if (!value?.includes(`gid://shopify/${resourcePrefix}/`)) {
      return value;
    }

    const mappedGid = this.mapSingleReference(resourceType, value);
    if (mappedGid) {
      return mappedGid;
    }

    // Always throw error for missing references per CLAUDE.md requirements
    throw new SyncError(
      `${resourceType.charAt(0).toUpperCase() + resourceType.slice(1)} reference not found in target store`,
      {
        resourceType,
        sourceGid: value,
        message: `${resourceType.charAt(0).toUpperCase() + resourceType.slice(1)} '${value}' must be synced before metaobjects. Run 'metasync sync ${resourceType}s' first.`
      }
    );
  }

  // Get the correct resource prefix for Shopify GIDs
  getResourcePrefix(resourceType) {
    switch (resourceType) {
      case 'metaobject': return 'Metaobject';
      case 'product': return 'Product';
      case 'collection': return 'Collection';
      case 'file': return 'MediaImage';
      default: return resourceType;
    }
  }

  // Handle list of references
  handleReferenceList(resourceType, value, isRequired = true) {
    if (!value) return value;

    try {
      const refs = JSON.parse(value);
      if (!Array.isArray(refs)) return value;

      const mappedRefs = [];
      const resourcePrefix = this.getResourcePrefix(resourceType);
      for (const ref of refs) {
        if (ref?.includes(`gid://shopify/${resourcePrefix}/`)) {
          const mappedGid = this.mapSingleReference(resourceType, ref);
          if (mappedGid) {
            mappedRefs.push(mappedGid);
          } else {
            // Always throw error for missing references per CLAUDE.md requirements
            throw new SyncError(
              `${resourceType.charAt(0).toUpperCase() + resourceType.slice(1)} reference not found in target store`,
              {
                resourceType,
                sourceGid: ref,
                message: `${resourceType.charAt(0).toUpperCase() + resourceType.slice(1)} '${ref}' must be synced before metaobjects. Run 'metasync sync ${resourceType}s' first.`
              }
            );
          }
        } else if (ref) {
          mappedRefs.push(ref);
        }
      }
      return JSON.stringify(mappedRefs);
    } catch (e) {
      // Re-throw SyncError as-is
      if (e instanceof SyncError) {
        throw e;
      }
      return value; // Not valid JSON, keep original
    }
  }

  // Get default value for null/undefined fields based on type
  getDefaultValue(fieldType) {
    if (fieldType === 'boolean') {
      return 'false'; // Booleans are strings in metaobject API
    }
    if (fieldType?.startsWith('list.')) {
      return '[]'; // Empty array for list types
    }
    if (fieldType === 'number_integer' || fieldType === 'number_decimal') {
      return '0'; // Default to 0 for numbers
    }
    return ''; // Empty string for other types
  }

  // Main field sanitization method
  sanitizeFieldValue(field) {
    let value = field.value;
    
    // Handle different field types
    switch (field.type) {
      case 'file_reference':
        value = this.handleFileReference(field, value);
        break;
        
      case 'metaobject_reference':
        value = this.handleSingleReference('metaobject', value, true);
        if (value === null) return null;
        break;
        
      case 'list.metaobject_reference':
        value = this.handleReferenceList('metaobject', value, true);
        if (value === null) return null;
        break;
        
      case 'product_reference':
        value = this.handleSingleReference('product', value, true);
        break;
        
      case 'list.product_reference':
        value = this.handleReferenceList('product', value, true);
        break;
    }
    
    // Handle null/undefined values
    if (value === null || value === undefined) {
      value = this.getDefaultValue(field.type);
    }
    
    return {
      key: field.key,
      value: value
    };
  }

  // Fetch existing metaobjects of a specific type from target store
  async fetchExistingMetaobjects(type, verbose) {
    const existingMap = new Map();
    try {
      let hasNextPage = true;
      let cursor = null;
      
      while (hasNextPage) {
        const response = await this.targetClient.request(GET_METAOBJECTS, {
          variables: {
            type,
            first: 250,
            after: cursor
          }
        });
        
        for (const edge of response.data.metaobjects.edges) {
          const obj = edge.node;
          if (obj.handle) {
            existingMap.set(obj.handle, obj);
          }
        }
        
        hasNextPage = response.data.metaobjects.pageInfo.hasNextPage;
        cursor = response.data.metaobjects.pageInfo.endCursor;
      }
    } catch (error) {
      if (verbose) {
        console.log(chalk.gray(`      Could not fetch existing ${type} metaobjects: ${error.message}`));
      }
    }
    return existingMap;
  }

  // Sanitize all fields for a metaobject, returning null if invalid references found
  sanitizeMetaobjectFields(metaobject, verbose) {
    const sanitizedFields = [];
    
    for (const field of metaobject.fields) {
      const sanitized = this.sanitizeFieldValue(field);
      if (sanitized === null) {
        if (verbose) {
          console.log(chalk.yellow(`      Skipped: ${metaobject.handle || metaobject.type} (missing references)`));
        }
        return null; // Signal that metaobject should be skipped
      }
      sanitizedFields.push(sanitized);
    }
    
    return sanitizedFields;
  }

  // Update an existing metaobject
  async updateMetaobject(metaobject, existing, sanitizedFields, verbose) {
    const input = { fields: sanitizedFields };
    
    const result = await this.targetClient.request(UPDATE_METAOBJECT, {
      variables: {
        id: existing.id,
        metaobject: input
      }
    });
    
    if (result.data.metaobjectUpdate.userErrors.length > 0) {
      if (verbose) {
        console.log(chalk.red(`      Failed to update ${metaobject.handle}: ${result.data.metaobjectUpdate.userErrors[0].message}`));
      }
      return { created: 0, updated: 0, errors: 1 };
    }
    
    if (verbose) {
      console.log(chalk.gray(`      Updated: ${metaobject.handle}`));
    }
    return { created: 0, updated: 1, errors: 0 };
  }

  // Create a new metaobject
  async createMetaobject(metaobject, type, sanitizedFields, verbose) {
    const input = {
      type,
      handle: metaobject.handle,
      fields: sanitizedFields
    };
    
    const result = await this.targetClient.request(CREATE_METAOBJECT, {
      variables: { metaobject: input }
    });
    
    if (result.data.metaobjectCreate.userErrors.length > 0) {
      const error = result.data.metaobjectCreate.userErrors[0];
      
      // Check if it's a duplicate or reserved error
      if (error.message.includes('already exists') || error.message.includes('reserved')) {
        if (verbose) {
          console.log(chalk.gray(`      Skipped: ${metaobject.handle || type}`));
        }
        return { created: 0, updated: 1, errors: 0 };
      }
      
      if (verbose) {
        console.log(chalk.red(`      Failed to create ${metaobject.handle || type}: ${error.message}`));
      }
      return { created: 0, updated: 0, errors: 1 };
    }
    
    if (verbose) {
      console.log(chalk.green(`      Created: ${metaobject.handle || result.data.metaobjectCreate.metaobject.id}`));
    }
    return { created: 1, updated: 0, errors: 0 };
  }

  // Process a single metaobject (create or update)
  async processMetaobject(metaobject, existing, type, verbose) {
    const sanitizedFields = this.sanitizeMetaobjectFields(metaobject, verbose);
    if (sanitizedFields === null) {
      return { created: 0, updated: 1, errors: 0 }; // Count as updated for skipped items
    }
    
    if (existing) {
      return await this.updateMetaobject(metaobject, existing, sanitizedFields, verbose);
    } else {
      return await this.createMetaobject(metaobject, type, sanitizedFields, verbose);
    }
  }
  
  async apply(verbose = false) {
    return this.standardApply(async () => {
      const metaobjects = this.db.getSourceMetaobjects();
      
      if (!metaobjects || metaobjects.length === 0) {
        if (verbose) {
          console.log(chalk.gray('    No metaobjects to apply'));
        }
        return {
          created: 0,
          updated: 0,
          errors: 0
        };
      }
      
      let created = 0;
      let updated = 0;
      let errors = 0;
    
    const metaobjectsByType = this.groupMetaobjectsByType(metaobjects);
    
    for (const [type, typeMetaobjects] of Object.entries(metaobjectsByType)) {
      const results = await this.processMetaobjectsOfType(type, typeMetaobjects, verbose);
      created += results.created;
      updated += results.updated;
      errors += results.errors;
    }
    
    return {
      created,
      updated,
      errors
    };
    }, { verbose });
  }

  // Group metaobjects by type for efficient processing
  groupMetaobjectsByType(metaobjects) {
    const metaobjectsByType = {};
    for (const metaobject of metaobjects) {
      if (!metaobjectsByType[metaobject.type]) {
        metaobjectsByType[metaobject.type] = [];
      }
      metaobjectsByType[metaobject.type].push(metaobject);
    }
    return metaobjectsByType;
  }

  // Handle metaobject processing errors
  handleMetaobjectError(error, type, metaobject) {
    const enhancedError = new SyncError(
      `Failed to create/update metaobject: ${error.message}`,
      {
        type: type,
        handle: metaobject.handle,
        fields: metaobject.fields,
        originalError: error.message
      }
    );
    handleError(enhancedError, 'CREATE_METAOBJECT', metaobject, false);
  }

  // Process all metaobjects of a specific type
  async processMetaobjectsOfType(type, typeMetaobjects, verbose) {
    if (verbose) {
      console.log(chalk.gray(`    Processing ${typeMetaobjects.length} ${type} metaobjects...`));
    }
    
    const existingMap = await this.fetchExistingMetaobjects(type, verbose);
    let created = 0;
    let updated = 0;
    let errors = 0;
    
    for (const metaobject of typeMetaobjects) {
      try {
        const existing = metaobject.handle ? existingMap.get(metaobject.handle) : null;
        const result = await this.processMetaobject(metaobject, existing, type, verbose);
        created += result.created;
        updated += result.updated;
        errors += result.errors;
      } catch (error) {
        errors++;
        this.handleMetaobjectError(error, type, metaobject);
      }
    }
    
    return { created, updated, errors };
  }
}
