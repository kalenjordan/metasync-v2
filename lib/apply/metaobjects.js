import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { handleError, SyncError } from '../utils/error-handler.js';
import { ReferenceResolver } from '../utils/reference-resolver.js';
import { AdaptiveBatchManager } from '../utils/adaptive-batch-manager.js';

// Helper to generate a batched mutation for multiple metaobjects
function generateBatchedMutation(operations) {
  const mutations = [];
  const args = [];
  
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (op.type === 'create') {
      args.push(`$metaobject${i}: MetaobjectCreateInput!`);
      mutations.push(`
        metaobject${i}: metaobjectCreate(metaobject: $metaobject${i}) {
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
      `);
    } else if (op.type === 'update') {
      args.push(`$id${i}: ID!, $metaobject${i}: MetaobjectUpdateInput!`);
      mutations.push(`
        metaobject${i}: metaobjectUpdate(id: $id${i}, metaobject: $metaobject${i}) {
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
      `);
    }
  }
  
  return `
    mutation BatchMetaobjects(${args.join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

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
    
    try {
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
        return { created: 0, updated: 0, errors: 1, response: result };
      }
      
      if (verbose) {
        console.log(chalk.gray(`      Updated: ${metaobject.handle}`));
      }
      return { created: 0, updated: 1, errors: 0, response: result };
    } catch (error) {
      // Re-throw with response attached for throttle detection
      error.response = error.response || { extensions: { cost: { throttleStatus: { currentlyAvailable: 0 } } } };
      throw error;
    }
  }

  // Create a new metaobject
  async createMetaobject(metaobject, type, sanitizedFields, verbose) {
    const input = {
      type,
      handle: metaobject.handle,
      fields: sanitizedFields
    };
    
    try {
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
          return { created: 0, updated: 1, errors: 0, response: result };
        }
        
        if (verbose) {
          console.log(chalk.red(`      Failed to create ${metaobject.handle || type}: ${error.message}`));
        }
        return { created: 0, updated: 0, errors: 1, response: result };
      }
      
      if (verbose) {
        console.log(chalk.green(`      Created: ${metaobject.handle || result.data.metaobjectCreate.metaobject.id}`));
      }
      return { created: 1, updated: 0, errors: 0, response: result };
    } catch (error) {
      // Re-throw with response attached for throttle detection
      error.response = error.response || { extensions: { cost: { throttleStatus: { currentlyAvailable: 0 } } } };
      throw error;
    }
  }

  // Process a single metaobject with response tracking for adaptive batching
  async processMetaobjectWithTracking(metaobject, existing, type, verbose) {
    const result = await this.processMetaobject(metaobject, existing, type, verbose);
    return result;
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
  
  async apply(verbose = false, batchSize = null) {
    return this.standardApply(async () => {
      // Get all metaobjects
      const allMetaobjects = this.db.getSourceMetaobjects();
      
      if (!allMetaobjects || allMetaobjects.length === 0) {
        if (verbose) {
          console.log(chalk.gray('    No metaobjects to apply'));
        }
        return {
          created: 0,
          updated: 0,
          errors: 0
        };
      }
      
      // Group by type first
      const metaobjectsByType = this.groupMetaobjectsByType(allMetaobjects);
      
      // Filter each type based on its own cursor
      let totalToProcess = 0;
      let totalSkipped = 0;
      const filteredByType = {};
      
      for (const [type, typeMetaobjects] of Object.entries(metaobjectsByType)) {
        // Get cursor for this specific type
        const typeCursor = this.db.getCursor(`metaobjects_apply:${type}`);
        const typeSyncedThrough = typeCursor?.synced_through || '1970-01-01T00:00:00Z';
        
        // Filter this type's metaobjects
        const filtered = typeMetaobjects.filter(m => {
          const metaobj = typeof m === 'string' ? JSON.parse(m) : m;
          return metaobj.updatedAt >= typeSyncedThrough;
        });
        
        if (filtered.length > 0) {
          filteredByType[type] = filtered;
          totalToProcess += filtered.length;
        }
        
        const skipped = typeMetaobjects.length - filtered.length;
        if (skipped > 0) {
          totalSkipped += skipped;
          if (verbose) {
            console.log(chalk.gray(`    Skipping ${skipped} already processed ${type} metaobjects`));
          }
        }
      }
      
      if (totalToProcess === 0) {
        if (verbose) {
          console.log(chalk.gray('    No new metaobjects to apply'));
        }
        return {
          created: 0,
          updated: 0,
          errors: 0
        };
      }
      
      const totalCount = totalToProcess;
      let processedCount = 0;
      let created = 0;
      let updated = 0;
      let errors = 0;
      
      // Initialize adaptive batch manager
      // Metaobject mutations cost ~20 points each (10 base + 10 operation)
      // Max query cost is 1000, so safe initial batch is 40 (40 * 20 = 800)
      const batchManager = new AdaptiveBatchManager({
        initialBatchSize: batchSize || 40,
        minBatchSize: 5,
        maxBatchSize: 45,  // Keep under 1000 cost limit (45 * 20 = 900)
        verbose
      });
      
      if (verbose) {
        console.log(chalk.gray(`    Using adaptive batch sizing (initial: ${batchManager.getBatchSize()})`));
        if (totalCount > 100) {
          console.log(chalk.gray(`    Note: Processing ${totalCount} metaobjects. Batch size will adapt based on API response.`));
        }
      }
    
    // Process each type with its filtered metaobjects
    for (const [type, typeMetaobjects] of Object.entries(filteredByType)) {
      // Get the current cursor for this type
      const typeCursor = this.db.getCursor(`metaobjects_apply:${type}`);
      const typeSyncedThrough = typeCursor?.synced_through || '1970-01-01T00:00:00Z';
      
      const results = await this.processMetaobjectsOfType(type, typeMetaobjects, totalCount, processedCount, verbose, batchManager, typeSyncedThrough, typeSyncedThrough);
      created += results.created;
      updated += results.updated;
      errors += results.errors;
      processedCount += typeMetaobjects.length;
      
      // Save per-type cursor with the highest timestamp from this type
      if (results.lastSuccessfulTimestamp && results.lastSuccessfulTimestamp !== typeSyncedThrough) {
        this.db.setCursor(`metaobjects_apply:${type}`, results.lastSuccessfulTimestamp);
      }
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
  async processMetaobjectsOfType(type, typeMetaobjects, totalCount, startPosition, verbose, batchManager, lastSuccessfulTimestamp, syncedThrough) {
    if (verbose) {
      console.log(chalk.gray(`    Processing ${typeMetaobjects.length} ${type} metaobjects...`));
    }
    
    const existingMap = await this.fetchExistingMetaobjects(type, verbose);
    let created = 0;
    let updated = 0;
    let errors = 0;
    let currentPosition = startPosition;
    let lastResponse = null;
    
    // Process metaobjects in adaptive batches
    let i = 0;
    while (i < typeMetaobjects.length) {
      // Get current batch size from manager
      const currentBatchSize = batchManager.getBatchSize();
      const batch = typeMetaobjects.slice(i, i + currentBatchSize);
      
      if (verbose) {
        console.log(chalk.gray(`      Processing batch of ${batch.length} items (batch size: ${currentBatchSize})`));
      }
      
      // Prepare batch operations
      const operations = [];
      const variables = {};
      const operationMappings = [];
      
      for (let j = 0; j < batch.length; j++) {
        const metaobject = batch[j];
        currentPosition++;
        
        // Update progress indicator for non-verbose mode
        if (!verbose && totalCount > 0) {
          this.updateProgress(currentPosition, totalCount, verbose);
        }
        
        const existing = metaobject.handle ? existingMap.get(metaobject.handle) : null;
        
        // Prepare the operation
        if (existing) {
          // Update operation
          const sanitizedFields = await this.sanitizeMetaobjectFields(metaobject, verbose, existing.id, true);
          
          if (sanitizedFields === null) {
            // Skip if fields can't be sanitized
            updated++;
            continue;
          }
          
          operations.push({ type: 'update', index: j });
          variables[`id${j}`] = existing.id;
          variables[`metaobject${j}`] = { fields: sanitizedFields };
          operationMappings.push({ 
            metaobject, 
            existing, 
            index: j, 
            isUpdate: true 
          });
        } else {
          // Create operation
          const placeholderGid = `placeholder_${metaobject.id}`;
          const sanitizedFields = await this.sanitizeMetaobjectFields(metaobject, verbose, placeholderGid, true);
          
          if (sanitizedFields === null) {
            // Skip if fields can't be sanitized
            updated++;
            continue;
          }
          
          operations.push({ type: 'create', index: j });
          variables[`metaobject${j}`] = {
            type,
            handle: metaobject.handle,
            fields: sanitizedFields
          };
          operationMappings.push({ 
            metaobject, 
            placeholderGid, 
            index: j, 
            isCreate: true 
          });
        }
      }
      
      // If no operations to perform, continue
      if (operations.length === 0) {
        i += currentBatchSize;
        continue;
      }
      
      // Generate and execute batched mutation
      const batchMutation = generateBatchedMutation(operations);
      
      try {
        const result = await this.targetClient.request(batchMutation, {
          variables
        });
        
        lastResponse = result;
        
        // Save throttle status to database for monitoring
        if (result.extensions?.cost) {
          const cost = result.extensions.cost;
          const throttleData = {
            batchSize: operations.length,
            apiCost: {
              requested: cost.requestedQueryCost,
              actual: cost.actualQueryCost
            },
            throttleStatus: cost.throttleStatus || null,
            timestamp: new Date().toISOString()
          };
          
          this.db.setSetting('sync.metaobjects.throttleStatus', JSON.stringify(throttleData.throttleStatus));
          this.db.setSetting('sync.metaobjects.apiCost', JSON.stringify(throttleData.apiCost));
          this.db.setSetting('sync.metaobjects.batchSize', operations.length);
          this.db.setSetting('sync.metaobjects.lastUpdate', throttleData.timestamp);
          
          if (verbose) {
            console.log(chalk.gray(`      API cost: ${JSON.stringify(cost)}`));
          }
        }
        
        // Process results
        const successfulItems = [];
        for (const mapping of operationMappings) {
          const operationResult = result.data[`metaobject${mapping.index}`];
          
          if (operationResult.userErrors.length > 0) {
            const error = operationResult.userErrors[0];
            
            // Check if it's a duplicate or reserved error
            if (error.message.includes('already exists') || error.message.includes('reserved')) {
              if (verbose) {
                console.log(chalk.gray(`      Skipped: ${mapping.metaobject.handle || type}`));
              }
              updated++;
              successfulItems.push(mapping.metaobject);
            } else {
              if (verbose) {
                console.log(chalk.red(`      Failed: ${mapping.metaobject.handle || type}: ${error.message}`));
              }
              errors++;
            }
          } else {
            if (mapping.isCreate) {
              created++;
              successfulItems.push(mapping.metaobject);
              if (verbose) {
                console.log(chalk.green(`      Created: ${mapping.metaobject.handle || operationResult.metaobject.id}`));
              }
              
              // Handle deferred references for created metaobjects
              if (operationResult.metaobject) {
                // Save the mapping
                this.db.setIdMap('metaobject', mapping.metaobject.id, operationResult.metaobject.id, mapping.metaobject.handle);
                
                // Update any deferred references that were saved with placeholder GID
                const deferredRefs = this.db.getDeferredReferencesByEntity(mapping.placeholderGid);
                for (const ref of deferredRefs) {
                  // Update the entity_gid to the actual created GID
                  this.db.deleteDeferredReference(ref.id);
                  this.db.saveDeferredReference(
                    ref.entity_type,
                    operationResult.metaobject.id,
                    ref.field_path,
                    ref.reference_type,
                    ref.source_reference_gid,
                    ref.metadata
                  );
                }
              }
            } else if (mapping.isUpdate) {
              updated++;
              successfulItems.push(mapping.metaobject);
              if (verbose) {
                console.log(chalk.gray(`      Updated: ${mapping.metaobject.handle}`));
              }
            }
          }
        }
        
        // Update last successful timestamp
        for (const item of successfulItems) {
          if (item.updatedAt && item.updatedAt > lastSuccessfulTimestamp) {
            lastSuccessfulTimestamp = item.updatedAt;
          }
        }
        
        
      } catch (error) {
        // Check if it's a throttle error or cost exceeded error
        const isThrottled = error.message?.includes('Throttled') || 
                           error.graphQLErrors?.some(e => e.extensions?.code === 'THROTTLED');
        const isCostExceeded = error.message?.includes('MAX_COST_EXCEEDED') ||
                              error.message?.includes('exceeds the single query max cost limit');
        
        if (isThrottled) {
          if (verbose) {
            console.log(chalk.yellow(`      Throttled on batch, waiting...`));
          }
          
          // Extract wait time from error response if available
          let waitTime = 1000; // Default 1 second
          
          // Try to get restore rate from the response extensions
          if (error.response?.extensions?.cost?.throttleStatus?.restoreRate) {
            waitTime = error.response.extensions.cost.throttleStatus.restoreRate;
          } else if (error.extensions?.cost?.throttleStatus?.restoreRate) {
            waitTime = error.extensions.cost.throttleStatus.restoreRate;
          }
          
          // Also update lastResponse for adaptive batch manager
          lastResponse = error;
          
          await new Promise(resolve => setTimeout(resolve, waitTime));
          
          // Retry the batch once
          try {
            const retryResult = await this.targetClient.request(batchMutation, {
              variables
            });
            
            lastResponse = retryResult;
            
            // Process retry results (same logic as above)
            const retrySuccessfulItems = [];
            for (const mapping of operationMappings) {
              const operationResult = retryResult.data[`metaobject${mapping.index}`];
              
              if (operationResult.userErrors.length > 0) {
                const error = operationResult.userErrors[0];
                if (error.message.includes('already exists') || error.message.includes('reserved')) {
                  updated++;
                  retrySuccessfulItems.push(mapping.metaobject);
                } else {
                  errors++;
                }
              } else {
                if (mapping.isCreate) {
                  created++;
                  retrySuccessfulItems.push(mapping.metaobject);
                  // Handle mapping and deferred references
                  if (operationResult.metaobject) {
                    this.db.setIdMap('metaobject', mapping.metaobject.id, operationResult.metaobject.id, mapping.metaobject.handle);
                    const deferredRefs = this.db.getDeferredReferencesByEntity(mapping.placeholderGid);
                    for (const ref of deferredRefs) {
                      this.db.deleteDeferredReference(ref.id);
                      this.db.saveDeferredReference(
                        ref.entity_type,
                        operationResult.metaobject.id,
                        ref.field_path,
                        ref.reference_type,
                        ref.source_reference_gid,
                        ref.metadata
                      );
                    }
                  }
                } else if (mapping.isUpdate) {
                  updated++;
                  retrySuccessfulItems.push(mapping.metaobject);
                }
              }
            }
            
            // Update timestamp for retry successful items
            for (const item of retrySuccessfulItems) {
              if (item.updatedAt && item.updatedAt > lastSuccessfulTimestamp) {
                lastSuccessfulTimestamp = item.updatedAt;
              }
            }
            
          } catch (retryError) {
            // Check if the retry also got throttled
            const retryThrottled = retryError.message?.includes('Throttled') || 
                                 retryError.graphQLErrors?.some(e => e.extensions?.code === 'THROTTLED');
            
            if (retryThrottled) {
              // Second throttle - let adaptive batch manager handle it
              lastResponse = retryError;
              // Don't count as errors yet, let the batch manager decide
              if (verbose) {
                console.log(chalk.yellow(`      Still throttled after retry, reducing batch size...`));
              }
            } else {
              // Different error on retry
              errors += operations.length;
              handleError(retryError, 'BATCH_METAOBJECT_MUTATION', { type, batchSize: operations.length }, false);
            }
          }
        } else if (isCostExceeded) {
          // Cost exceeded - batch size is too large
          if (verbose) {
            console.log(chalk.yellow(`      Batch size ${operations.length} exceeds cost limit, reducing...`));
          }
          
          // Force reduction in batch size
          const newBatchSize = Math.max(5, Math.floor(operations.length * 0.5));
          batchManager.currentBatchSize = newBatchSize;
          
          // Retry with smaller batches
          // Process the failed batch in smaller chunks
          const smallerBatchSize = newBatchSize;
          for (let j = 0; j < operations.length; j += smallerBatchSize) {
            const smallBatch = operations.slice(j, Math.min(j + smallerBatchSize, operations.length));
            const smallVariables = {};
            const smallMappings = [];
            
            // Rebuild variables for smaller batch
            for (let k = 0; k < smallBatch.length; k++) {
              const origIndex = smallBatch[k].index;
              const mapping = operationMappings.find(m => m.index === origIndex);
              if (smallBatch[k].type === 'create') {
                smallVariables[`metaobject${k}`] = variables[`metaobject${origIndex}`];
              } else {
                smallVariables[`id${k}`] = variables[`id${origIndex}`];
                smallVariables[`metaobject${k}`] = variables[`metaobject${origIndex}`];
              }
              smallMappings.push({ ...mapping, index: k });
            }
            
            // Generate smaller batch mutation
            const smallBatchMutation = generateBatchedMutation(smallBatch.map((op, idx) => ({ ...op, index: idx })));
            
            try {
              const smallResult = await this.targetClient.request(smallBatchMutation, {
                variables: smallVariables
              });
              
              // Process results from smaller batch
              for (const mapping of smallMappings) {
                const operationResult = smallResult.data[`metaobject${mapping.index}`];
                if (operationResult.userErrors.length > 0) {
                  const error = operationResult.userErrors[0];
                  if (error.message.includes('already exists') || error.message.includes('reserved')) {
                    updated++;
                  } else {
                    errors++;
                  }
                } else {
                  if (mapping.isCreate) {
                    created++;
                    if (operationResult.metaobject) {
                      this.db.setIdMap('metaobject', mapping.metaobject.id, operationResult.metaobject.id, mapping.metaobject.handle);
                      const deferredRefs = this.db.getDeferredReferencesByEntity(mapping.placeholderGid);
                      for (const ref of deferredRefs) {
                        this.db.deleteDeferredReference(ref.id);
                        this.db.saveDeferredReference(
                          ref.entity_type,
                          operationResult.metaobject.id,
                          ref.field_path,
                          ref.reference_type,
                          ref.source_reference_gid,
                          ref.metadata
                        );
                      }
                    }
                  } else if (mapping.isUpdate) {
                    updated++;
                  }
                }
                
                // Update timestamp
                if (mapping.metaobject.updatedAt && mapping.metaobject.updatedAt > lastSuccessfulTimestamp) {
                  lastSuccessfulTimestamp = mapping.metaobject.updatedAt;
                }
              }
            } catch (smallBatchError) {
              // If even smaller batch fails, count as errors
              errors += smallBatch.length;
              if (verbose) {
                console.log(chalk.red(`      Failed even with smaller batch size ${smallBatch.length}`));
              }
            }
          }
        } else {
          // Not a throttle or cost error, handle normally
          errors += operations.length;
          handleError(error, 'BATCH_METAOBJECT_MUTATION', { type, batchSize: operations.length }, false);
        }
      }
      
      // Adapt batch size based on API response
      if (lastResponse) {
        const adaptation = await batchManager.adapt(lastResponse);
        
        if (!adaptation.shouldContinue) {
          if (verbose) {
            console.log(chalk.red(`    ❌ Too many consecutive throttles. Stopping.`));
          }
          break;
        }
      }
      
      // Move to next batch
      i += currentBatchSize;
      
      // Small delay between batches (batch manager handles throttle waits)
      if (i < typeMetaobjects.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    
    return { created, updated, errors, lastSuccessfulTimestamp };
  }
}
