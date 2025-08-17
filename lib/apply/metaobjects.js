import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { handleError, SyncError } from '../utils/error-handler.js';
import { ReferenceResolver } from '../utils/reference-resolver.js';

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

const FETCH_METAOBJECTS_BY_TYPE = `
  query GetMetaobjectByHandle($type: String!, $first: Int!, $query: String) {
    metaobjects(type: $type, first: $first, query: $query) {
      edges {
        node {
          id
          handle
        }
      }
    }
  }
`;

export class MetaobjectsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'metaobjects');
    this.skipAutoMapping = options.skipAutoMapping || false;
    this.referenceResolver = new ReferenceResolver(database, targetClient, options);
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
  async sanitizeFieldValue(field, metaobjectGid = null, deferIfMissing = false) {
    let value = field.value;
    
    // Handle different field types
    switch (field.type) {
      case 'file_reference':
      case 'metaobject_reference':
      case 'product_reference':
      case 'collection_reference':
      case 'variant_reference':
        value = await this.referenceResolver.resolve(value, {
          field: field.key,
          fieldType: field.type
        }, {
          deferIfMissing,
          entityType: 'metaobject',
          entityGid: metaobjectGid,
          fieldPath: `fields.${field.key}`
        });
        if (value === null && !deferIfMissing) return null;
        break;
        
      case 'list.file_reference':
      case 'list.metaobject_reference':
      case 'list.product_reference':
      case 'list.collection_reference':
      case 'list.variant_reference':
        value = await this.referenceResolver.resolveList(value, {
          field: field.key,
          fieldType: field.type
        }, {
          deferIfMissing,
          entityType: 'metaobject',
          entityGid: metaobjectGid,
          fieldPath: `fields.${field.key}`
        });
        if (value === null && !deferIfMissing) return null;
        break;
    }
    
    // Handle null/undefined values
    // Special case: if deferring and value is null, mark as deferred
    if (value === null && deferIfMissing) {
      return {
        key: field.key,
        value: null,
        deferred: true
      };
    }
    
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

  // Sanitize all fields for a metaobject, optionally deferring unresolvable references
  async sanitizeMetaobjectFields(metaobject, verbose, targetGid = null, deferIfMissing = false) {
    const sanitizedFields = [];
    let hasDeferred = false;
    
    for (const field of metaobject.fields) {
      const sanitized = await this.sanitizeFieldValue(field, targetGid, deferIfMissing);
      if (sanitized === null && !deferIfMissing) {
        if (verbose) {
          console.log(chalk.yellow(`      Skipped: ${metaobject.handle || metaobject.type} (missing references)`));
        }
        return null; // Signal that metaobject should be skipped
      }
      
      // If value was deferred, skip adding it but continue processing
      if (sanitized && sanitized.deferred) {
        hasDeferred = true;
        // Skip this field for now - it will be resolved in phase 2
      } else {
        sanitizedFields.push(sanitized);
      }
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
    let result;
    if (existing) {
      // For existing metaobjects, we can defer references immediately
      const sanitizedFields = await this.sanitizeMetaobjectFields(metaobject, verbose, existing.id, true);
      
      if (sanitizedFields === null) {
        return { created: 0, updated: 1, errors: 0 };
      }
      
      result = await this.updateMetaobject(metaobject, existing, sanitizedFields, verbose);
    } else {
      // For new metaobjects, we always use deferred resolution
      // We'll use a placeholder GID temporarily
      const placeholderGid = `placeholder_${metaobject.id}`;
      const sanitizedFields = await this.sanitizeMetaobjectFields(metaobject, verbose, placeholderGid, true);
      
      if (sanitizedFields === null) {
        // Skip creation if all fields would be missing
        return { created: 0, updated: 1, errors: 0 };
      }
      
      result = await this.createMetaobject(metaobject, type, sanitizedFields, verbose);
      
      // If created successfully, update deferred references with real GID
      if (result.created > 0) {
        const createdMetaobject = await this.fetchMetaobjectByHandle(type, metaobject.handle);
        if (createdMetaobject) {
          // Save the mapping
          this.db.setIdMap('metaobject', metaobject.id, createdMetaobject.id, metaobject.handle);
          
          // Update any deferred references that were saved with placeholder GID
          const deferredRefs = this.db.getDeferredReferencesByEntity(placeholderGid);
          for (const ref of deferredRefs) {
            // Update the entity_gid to the actual created GID
            this.db.deleteDeferredReference(ref.id);
            this.db.saveDeferredReference(
              ref.entity_type,
              createdMetaobject.id,
              ref.field_path,
              ref.reference_type,
              ref.source_reference_gid,
              ref.metadata
            );
          }
        }
      }
    }
    
    return result;
  }
  
  // Helper to fetch a metaobject by handle after creation
  async fetchMetaobjectByHandle(type, handle) {
    if (!handle) return null;
    
    try {
      const result = await this.targetClient.request(FETCH_METAOBJECTS_BY_TYPE, {
        variables: {
          type,
          first: 1,
          query: `handle:${handle}`
        }
      });
      
      const edges = result.data.metaobjects.edges;
      return edges.length > 0 ? edges[0].node : null;
    } catch {
      return null;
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
      
      const totalCount = metaobjects.length;
      let processedCount = 0;
      let created = 0;
      let updated = 0;
      let errors = 0;
    
    const metaobjectsByType = this.groupMetaobjectsByType(metaobjects);
    
    for (const [type, typeMetaobjects] of Object.entries(metaobjectsByType)) {
      const results = await this.processMetaobjectsOfType(type, typeMetaobjects, totalCount, processedCount, verbose);
      created += results.created;
      updated += results.updated;
      errors += results.errors;
      processedCount += typeMetaobjects.length;
    }
    
    // Clear progress indicator before showing results
    if (!verbose && totalCount > 0) {
      this.clearProgress(verbose);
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
  async processMetaobjectsOfType(type, typeMetaobjects, totalCount, startPosition, verbose) {
    if (verbose) {
      console.log(chalk.gray(`    Processing ${typeMetaobjects.length} ${type} metaobjects...`));
    }
    
    const existingMap = await this.fetchExistingMetaobjects(type, verbose);
    let created = 0;
    let updated = 0;
    let errors = 0;
    let currentPosition = startPosition;
    
    for (const metaobject of typeMetaobjects) {
      currentPosition++;
      
      // Update progress indicator for non-verbose mode
      if (!verbose && totalCount > 0) {
        this.updateProgress(currentPosition, totalCount, verbose);
      }
      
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
