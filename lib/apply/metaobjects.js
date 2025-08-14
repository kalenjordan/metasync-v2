import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

const GET_METAOBJECT_DEFINITIONS = `
  query GetMetaobjectDefinitions($first: Int!) {
    metaobjectDefinitions(first: $first) {
      edges {
        node {
          type
          name
        }
      }
    }
  }
`;

const CREATE_METAOBJECT_DEFINITION = `
  mutation CreateMetaobjectDefinition($definition: MetaobjectDefinitionCreateInput!) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition {
        id
        type
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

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

export class MetaobjectsApply {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  // Helper to handle null values in metaobject fields
  // Returns null if the field contains an invalid reference that would cause an error
  sanitizeFieldValue(field) {
    let value = field.value;
    
    // Handle file references - need to map them
    if (field.type === 'file_reference' && value && value.includes('gid://shopify/')) {
      // Try to map the file reference
      const mapping = this.db.getIdMap('file', value);
      if (mapping && mapping.target_gid) {
        value = mapping.target_gid;
      } else {
        // File doesn't exist in target - fail with clear error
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
    }
    
    // Handle metaobject references - need to map them
    if (field.type === 'metaobject_reference' && value && value.includes('gid://shopify/Metaobject/')) {
      const mapping = this.db.getIdMap('metaobject', value);
      if (!mapping) {
        // Referenced metaobject doesn't exist in target
        return null;
      }
      value = mapping.target_gid;
    }
    
    // Handle list of metaobject references
    if (field.type === 'list.metaobject_reference' && value) {
      try {
        const refs = JSON.parse(value);
        if (Array.isArray(refs)) {
          const mappedRefs = [];
          for (const ref of refs) {
            if (ref && ref.includes('gid://shopify/Metaobject/')) {
              const mapping = this.db.getIdMap('metaobject', ref);
              if (!mapping) {
                // One of the referenced metaobjects doesn't exist in target
                return null;
              }
              mappedRefs.push(mapping.target_gid);
            } else {
              mappedRefs.push(ref);
            }
          }
          value = JSON.stringify(mappedRefs);
        }
      } catch (e) {
        // Not valid JSON, keep original value
      }
    }
    
    // Handle product references - need to map them
    if (field.type === 'product_reference' && value && value.includes('gid://shopify/Product/')) {
      const mapping = this.db.getIdMap('product', value);
      if (mapping && mapping.target_gid) {
        value = mapping.target_gid;
      } else {
        // Product doesn't exist in target - skip this field
        console.log(chalk.yellow(`      Warning: Product reference ${value} not found in target`));
        value = '';
      }
    }
    
    // Handle list of product references
    if (field.type === 'list.product_reference' && value) {
      try {
        const refs = JSON.parse(value);
        if (Array.isArray(refs)) {
          const mappedRefs = [];
          for (const ref of refs) {
            if (ref && ref.includes('gid://shopify/Product/')) {
              const mapping = this.db.getIdMap('product', ref);
              if (mapping && mapping.target_gid) {
                mappedRefs.push(mapping.target_gid);
              } else {
                console.log(chalk.yellow(`      Warning: Product reference ${ref} not found in target - skipping`));
                // Skip this product reference instead of failing
              }
            } else if (ref) {
              mappedRefs.push(ref);
            }
          }
          // If no valid product references remain, use empty array
          value = JSON.stringify(mappedRefs);
        }
      } catch (e) {
        // Not valid JSON, keep original value
      }
    }
    
    // Handle null values based on field type
    if (value === null || value === undefined) {
      if (field.type === 'boolean') {
        value = 'false'; // Booleans are strings in metaobject API
      } else if (field.type && field.type.startsWith('list.')) {
        value = '[]'; // Empty array for list types
      } else if (field.type === 'number_integer' || field.type === 'number_decimal') {
        value = '0'; // Default to 0 for numbers
      } else {
        // For other types, use empty string
        value = '';
      }
    }
    
    return {
      key: field.key,
      value: value
    };
  }
  
  async apply(verbose = false) {
    const metaobjects = this.db.getSourceMetaobjects();
    
    if (!metaobjects || metaobjects.length === 0) {
      console.log(chalk.gray('  No metaobjects to apply'));
      return {
        created: 0,
        updated: 0,
        errors: 0,
        stopped: false
      };
    }
    
    let created = 0;
    let updated = 0;
    let errors = 0;
    let skipped = 0;
    
    // Group metaobjects by type for efficient processing
    const metaobjectsByType = {};
    for (const metaobject of metaobjects) {
      if (!metaobjectsByType[metaobject.type]) {
        metaobjectsByType[metaobject.type] = [];
      }
      metaobjectsByType[metaobject.type].push(metaobject);
    }
    
    for (const [type, typeMetaobjects] of Object.entries(metaobjectsByType)) {
      if (verbose) {
        console.log(chalk.gray(`    Processing ${typeMetaobjects.length} ${type} metaobjects...`));
      }
      
      // Get existing metaobjects of this type from target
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
      
      // Process each metaobject
      for (const metaobject of typeMetaobjects) {
        try {
          const existing = metaobject.handle ? existingMap.get(metaobject.handle) : null;
          
          if (existing) {
            // Update existing metaobject
            const sanitizedFields = [];
            let hasInvalidReference = false;
            
            for (const field of metaobject.fields) {
              const sanitized = this.sanitizeFieldValue(field);
              if (sanitized === null) {
                hasInvalidReference = true;
                break;
              }
              sanitizedFields.push(sanitized);
            }
            
            if (hasInvalidReference) {
              skipped++;
              if (verbose) {
                console.log(chalk.yellow(`      Skipped: ${metaobject.handle} (missing references)`));
              }
              continue;
            }
            
            const input = {
              fields: sanitizedFields
            };
            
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
              errors++;
            } else {
              updated++;
              if (verbose) {
                console.log(chalk.gray(`      Updated: ${metaobject.handle}`));
              }
            }
          } else {
            // Create new metaobject
            const sanitizedFields = [];
            let hasInvalidReference = false;
            
            for (const field of metaobject.fields) {
              const sanitized = this.sanitizeFieldValue(field);
              if (sanitized === null) {
                hasInvalidReference = true;
                break;
              }
              sanitizedFields.push(sanitized);
            }
            
            if (hasInvalidReference) {
              skipped++;
              if (verbose) {
                console.log(chalk.yellow(`      Skipped: ${metaobject.handle || type} (missing references)`));
              }
              continue;
            }
            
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
                skipped++;
                if (verbose) {
                  console.log(chalk.gray(`      Skipped: ${metaobject.handle || type}`));
                }
              } else {
                if (verbose) {
                  console.log(chalk.red(`      Failed to create ${metaobject.handle || type}: ${error.message}`));
                }
                errors++;
              }
            } else {
              created++;
              if (verbose) {
                console.log(chalk.green(`      Created: ${metaobject.handle || result.data.metaobjectCreate.metaobject.id}`));
              }
            }
          }
        } catch (error) {
          errors++;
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
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${created + updated} metaobjects (${created} created, ${updated} updated)`));
    if (errors > 0) console.log(chalk.red(`  Errors: ${errors}`));
    
    return {
      created,
      updated,
      errors,
      stopped: false
    };
  }
}

export class MetaobjectDefinitionsApply {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  // Recursively apply metaobject definition and its dependencies
  async applyMetaobjectDefinitionWithDependencies(definition, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose = false) {
    // If already applied, return success
    if (appliedDefinitions.has(definition.type)) {
      return { success: true, created: false, skipped: true, skipReason: 'already_applied' };
    }
    
    // If exists in target, mark as applied and return
    if (existingDefinitions.has(definition.type)) {
      appliedDefinitions.add(definition.type);
      return { success: true, created: false, skipped: true, skipReason: 'exists' };
    }
    
    // Only log processing if verbose
    if (verbose) {
      console.log(chalk.cyan(`    Processing: ${definition.name} (${definition.type})`));
    }
    
    if (verbose) {
      console.log(chalk.gray(`      GID: ${definition.id || 'no GID'}`));
    }
    
    // Find and resolve dependencies first
    if (definition.fieldDefinitions) {
      for (const field of definition.fieldDefinitions) {
        // Check for metaobject reference dependencies
        if (field.validations) {
          for (const validation of field.validations) {
            if (validation.name === 'metaobject_definition_id' && validation.value) {
              // Find the source definition that has this GID
              const dependencyDef = allDefinitions.find(def => def.id === validation.value);
              if (dependencyDef && !appliedDefinitions.has(dependencyDef.type)) {
                if (verbose) {
                  console.log(chalk.yellow(`      → Dependency needed: ${dependencyDef.name} (${dependencyDef.type})`));
                }
                
                // Recursively apply the dependency first
                const depResult = await this.applyMetaobjectDefinitionWithDependencies(
                  dependencyDef, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
                );
                
                if (!depResult.success) {
                  console.log(chalk.red(`\n❌ Failed to create dependency: ${dependencyDef.type}`));
                  return { success: false, created: false, skipped: false, error: `Dependency ${dependencyDef.type} failed` };
                }
              }
            }
          }
        }
      }
    }
    
    // Now apply this definition
    return await this.createSingleMetaobjectDefinition(definition, gidMapping, verbose);
  }
  
  // Create a single metaobject definition
  async createSingleMetaobjectDefinition(definition, gidMapping, verbose = false) {
    if (verbose) {
      console.log(chalk.blue(`      Creating: ${definition.name} (${definition.type})`));
    }
    
    if (verbose) {
      console.log(chalk.gray(`        GID: ${definition.id || 'no GID'}`));
      if (definition.fieldDefinitions && definition.fieldDefinitions.length > 0) {
        definition.fieldDefinitions.forEach((field, index) => {
          console.log(chalk.gray(`        Field ${index}: ${field.key} (${field.type?.name || 'unknown type'})`));
          if (field.validations && field.validations.length > 0) {
            field.validations.forEach(validation => {
              console.log(chalk.gray(`          Validation: ${validation.name} = ${validation.value}`));
            });
          }
        });
      }
    }

    try {
      const input = {
        type: definition.type,
        name: definition.name,
        description: definition.description
      };
      
      // Add field definitions with GID mapping for validations
      if (definition.fieldDefinitions && definition.fieldDefinitions.length > 0) {
        input.fieldDefinitions = definition.fieldDefinitions.map(field => {
          const fieldDef = {
            key: field.key,
            name: field.name,
            description: field.description,
            required: field.required,
            type: field.type.name
          };
          
          // Map GIDs in validations if present
          if (field.validations && field.validations.length > 0) {
            fieldDef.validations = field.validations.map(validation => {
              if (validation.name === 'metaobject_definition_id' && validation.value) {
                const mappedGid = gidMapping.get(validation.value);
                if (mappedGid) {
                  if (verbose) {
                    console.log(chalk.gray(`        Mapped validation GID: ${validation.value} -> ${mappedGid}`));
                  }
                  return {
                    name: validation.name,
                    value: mappedGid
                  };
                } else {
                  if (verbose) {
                    console.log(chalk.yellow(`        Warning: Could not map validation GID: ${validation.value}`));
                  }
                  // Skip this validation if we can't map it
                  return null;
                }
              }
              return validation;
            }).filter(v => v !== null); // Remove null validations
          }
          
          return fieldDef;
        });
      }
      
      // Add access settings
      if (definition.access) {
        input.access = {
          admin: definition.access.admin || 'PUBLIC_READ_WRITE',
          storefront: definition.access.storefront || 'NONE'
        };
      }
      
      let result;
      try {
        result = await this.targetClient.request(CREATE_METAOBJECT_DEFINITION, {
          variables: { definition: input }
        });
      } catch (error) {
        // Check if it's a reserved type error (non-critical)
        if (error.message && error.message.includes('Not authorized') && error.message.includes('reserved')) {
          // Don't log here - will be tracked as notice at higher level
          return { success: true, created: false, skipped: true, skipReason: 'reserved_type' };
        }
        // Add entity context to other errors
        const enhancedMessage = `Failed to create metaobject definition:\n` +
          `  Name: ${definition.name}\n` +
          `  Type: ${definition.type}\n` +
          `  ID: ${definition.id || 'N/A'}\n` +
          `\n${error.message}`;
        error.message = enhancedMessage;
        throw error;
      }
      
      if (result.data.metaobjectDefinitionCreate.userErrors.length > 0) {
        const errors = result.data.metaobjectDefinitionCreate.userErrors;
        
        // Check if it's a duplicate error
        if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('already been taken'))) {
          return { success: true, created: false, skipped: true, skipReason: 'duplicate' };
        }
        // Check if it's an access denied error
        else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
          return { success: true, created: false, skipped: true, skipReason: 'access_denied' };
        }
        // Check if it's a reserved type error
        else if (errors.some(e => e.message.includes('Not authorized') && e.message.includes('reserved'))) {
          // Don't log here - will be tracked as notice at higher level
          return { success: true, created: false, skipped: true, skipReason: 'reserved_type' };
        }
        // Check if it's a validation dependency error (metaobject reference not found)
        else if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
          return { success: true, created: false, skipped: true, skipReason: 'missing_dependency' };
        } else {
          // Let other errors bubble up to the global error handler with full context
          const errorMessage = `Failed to create metaobject definition:\n` +
            `  Name: ${definition.name}\n` +
            `  Type: ${definition.type}\n` +
            `  ID: ${definition.id || 'N/A'}\n` +
            `\nValidation errors:\n${errors.map(e => `  - ${e.message}${e.field ? ` (field: ${e.field})` : ''}`).join('\n')}`;
          const error = new Error(errorMessage);
          error.operation = 'CREATE_METAOBJECT_DEFINITION';
          error.resource = definition;
          throw error;
        }
      } else {
        // Update GID mapping for newly created definition
        if (result.data.metaobjectDefinitionCreate.metaobjectDefinition && definition.id) {
          const newTargetGid = result.data.metaobjectDefinitionCreate.metaobjectDefinition.id;
          if (newTargetGid) {
            gidMapping.set(definition.id, newTargetGid);
            if (verbose) {
              console.log(chalk.green(`        ✓ Created successfully`));
              console.log(chalk.gray(`          Mapped GID: ${definition.id} → ${newTargetGid}`));
            }
          }
        }
        
        return { success: true, created: true, skipped: false };
      }
      
    } catch (error) {
      // Check if it's an access denied error at the GraphQL level
      if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
        return { success: true, created: false, skipped: true, skipReason: 'access_denied' };
      } else {
        // Re-throw to let the global error handler catch it
        throw error;
      }
    }
  }
  
  async applyMetaobjectDefinitions(verbose = false) {
    const definitions = this.db.getSourceMetaobjectDefinitions();
    let totalApplied = 0;
    let totalCreated = 0;
    let totalSkipped = 0;
    let totalErrors = 0;
    const notices = []; // Track notices to display at the end
    
    // Check existing metaobject definitions in target and build GID mapping
    const existingDefinitions = new Set();
    const gidMapping = new Map(); // source GID -> target GID
    try {
      const response = await this.targetClient.request(`
        query GetMetaobjectDefinitions($first: Int!) {
          metaobjectDefinitions(first: $first) {
            edges {
              node {
                id
                type
                name
              }
            }
          }
        }
      `, {
        variables: { first: 250 }
      });
      
      for (const edge of response.data.metaobjectDefinitions.edges) {
        const def = edge.node;
        existingDefinitions.add(def.type);
        
        // Try to find the corresponding source definition to map GIDs
        const sourceDefinition = definitions.find(sourceDef => sourceDef.type === def.type);
        if (sourceDefinition && sourceDefinition.id) {
          gidMapping.set(sourceDefinition.id, def.id);
          if (verbose) {
            console.log(chalk.gray(`      Mapped GID: ${sourceDefinition.id} -> ${def.id} (${def.type})`));
          }
        }
      }
      
      if (verbose && existingDefinitions.size > 0) {
        console.log(chalk.gray(`      Found ${existingDefinitions.size} existing metaobject definitions in target`));
      }
    } catch (error) {
      if (verbose) {
        console.log(chalk.gray(`    Could not query existing metaobject definitions`));
      }
    }
    
    // Track applied definitions to avoid duplicates
    const appliedDefinitions = new Set();
    const failedDefinitions = [];
    
    // Apply each definition with recursive dependency resolution
    for (const definition of definitions) {
      if (appliedDefinitions.has(definition.type)) {
        continue; // Already applied as a dependency
      }
      
      try {
        const result = await this.applyMetaobjectDefinitionWithDependencies(
          definition, definitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
        );
        
        if (result.success) {
          if (result.created) {
            totalCreated++;
            totalApplied++;
          } else if (result.skipped) {
            totalSkipped++;
            // Track reserved type as notice
            if (result.skipReason === 'reserved_type') {
              notices.push(`Metaobject definition '${definition.type}' is reserved for another application`);
            }
          }
          appliedDefinitions.add(definition.type);
        } else {
          totalErrors++;
          failedDefinitions.push({
            name: definition.name,
            type: definition.type,
            error: result.error || 'Unknown error'
          });
        }
      } catch (error) {
        // Check if it's a reserved type error (non-critical, just skip)
        if (error.message && error.message.includes('Not authorized') && error.message.includes('reserved')) {
          // Track as a notice
          notices.push(`Metaobject definition '${definition.type}' is reserved for another application`);
          totalSkipped++;
          appliedDefinitions.add(definition.type);
          continue;
        }
        
        // For other errors, track them but continue
        totalErrors++;
        failedDefinitions.push({
          name: definition.name,
          type: definition.type,
          error: error.message
        });
        console.error(chalk.red(`    Error: ${definition.type} - ${error.message}`));
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} metaobject definitions (${totalCreated} created, ${totalSkipped} skipped)`));
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
      if (failedDefinitions.length > 0) {
        console.log(chalk.red('\n  Failed definitions:'));
        failedDefinitions.forEach(failed => {
          console.log(chalk.red(`    - ${failed.name} (${failed.type}): ${failed.error}`));
        });
      }
    }
    
    return {
      applied: totalApplied,
      created: totalCreated,
      skipped: totalSkipped,
      errors: totalErrors,
      notices: notices
    };
  }
}