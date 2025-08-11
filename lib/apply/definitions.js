import chalk from 'chalk';

const GET_METAFIELD_DEFINITIONS = `
  query GetMetafieldDefinitions($namespace: String!, $ownerType: MetafieldOwnerType!, $first: Int!) {
    metafieldDefinitions(namespace: $namespace, ownerType: $ownerType, first: $first) {
      edges {
        node {
          id
          namespace
          key
          name
        }
      }
    }
  }
`;

const CREATE_METAFIELD_DEFINITION = `
  mutation CreateMetafieldDefinition($definition: MetafieldDefinitionInput!) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition {
        id
        namespace
        key
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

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

export class DefinitionsApply {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  // Sort metaobject definitions by dependencies (definitions that are referenced come first)
  sortMetaobjectDefinitionsByDependencies(definitions) {
    const definitionMap = new Map();
    const dependencyMap = new Map();
    
    // Build maps
    for (const def of definitions) {
      definitionMap.set(def.type, def);
      dependencyMap.set(def.type, new Set());
    }
    
    // Find dependencies by looking at field definitions
    for (const def of definitions) {
      if (def.fieldDefinitions) {
        for (const field of def.fieldDefinitions) {
          // Check if field type references another metaobject
          if (field.type && field.type.name) {
            // Handle metaobject reference types (e.g., "metaobject_banner_config")
            if (field.type.name.startsWith('metaobject_')) {
              const referencedType = field.type.name.replace('metaobject_', '');
              if (definitionMap.has(referencedType)) {
                dependencyMap.get(def.type).add(referencedType);
              }
            }
          }
          
          // Also check validations for metaobject references
          if (field.validations) {
            for (const validation of field.validations) {
              if (validation.name === 'metaobject_definition_id' && validation.value) {
                // Extract metaobject type from GID if possible
                // GID format is usually gid://shopify/MetaobjectDefinition/{id}
                // But we might need to resolve this differently
                // For now, we'll rely on the field type detection above
              }
            }
          }
        }
      }
    }
    
    // Topological sort to ensure dependencies are created first
    const sorted = [];
    const visited = new Set();
    const visiting = new Set();
    
    const visit = (type) => {
      if (visiting.has(type)) {
        // Circular dependency detected - skip to avoid infinite loop
        return;
      }
      if (visited.has(type)) {
        return;
      }
      
      visiting.add(type);
      
      // Visit all dependencies first
      for (const dependency of dependencyMap.get(type) || []) {
        visit(dependency);
      }
      
      visiting.delete(type);
      visited.add(type);
      sorted.push(definitionMap.get(type));
    };
    
    // Visit all definitions
    for (const type of definitionMap.keys()) {
      visit(type);
    }
    
    return sorted;
  }
  
  async applyMetafieldDefinitions(verbose = false) {
    console.log(chalk.cyan('Applying metafield definitions to target...'));
    
    const definitions = this.db.getSourceMetafieldDefinitions();
    let totalApplied = 0;
    let totalCreated = 0;
    let totalSkipped = 0;
    let totalErrors = 0;
    
    // Group definitions by namespace and owner type for efficient checking
    const definitionGroups = {};
    for (const def of definitions) {
      const groupKey = `${def.namespace}_${def.ownerType}`;
      if (!definitionGroups[groupKey]) {
        definitionGroups[groupKey] = [];
      }
      definitionGroups[groupKey].push(def);
    }
    
    // Check existing definitions for each namespace/owner type combination
    const existingDefinitions = new Set();
    for (const groupKey in definitionGroups) {
      const [namespace, ownerType] = groupKey.split('_');
      try {
        const response = await this.targetClient.request(GET_METAFIELD_DEFINITIONS, {
          variables: {
            namespace: namespace,
            ownerType: ownerType,
            first: 250
          }
        });
        
        for (const edge of response.data.metafieldDefinitions.edges) {
          const def = edge.node;
          existingDefinitions.add(`${def.namespace}.${def.key}_${ownerType}`);
        }
      } catch (error) {
        // If we can't query, we'll try to create and handle errors
        if (verbose) {
          console.log(chalk.gray(`    Could not query existing definitions for ${namespace} (${ownerType})`));
        }
      }
    }
    
    for (const definition of definitions) {
      const defKey = `${definition.namespace}.${definition.key}_${definition.ownerType}`;
      
      // Skip if already exists
      if (existingDefinitions.has(defKey)) {
        totalSkipped++;
        if (verbose) {
          console.log(chalk.gray(`    Skipped (exists): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
        }
        continue;
      }
      
      if (verbose) {
        console.log(chalk.cyan(`    Applying: ${definition.namespace}.${definition.key} (${definition.ownerType}) [GID: ${definition.id}]`));
      }
      
      try {
        const input = {
          namespace: definition.namespace,
          key: definition.key,
          name: definition.name,
          description: definition.description,
          ownerType: definition.ownerType,
          type: definition.type.name
        };
        
        // Add validations if present
        if (definition.validations && definition.validations.length > 0) {
          input.validations = definition.validations.map(v => ({
            name: v.name,
            value: v.value
          }));
        }
        
        // Add pin position if present (but we'll handle pinned limit errors gracefully)
        if (definition.pinnedPosition) {
          input.pin = true;
        }
        
        const result = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
          variables: { definition: input }
        });
        
        if (result.data.metafieldDefinitionCreate.userErrors.length > 0) {
          const errors = result.data.metafieldDefinitionCreate.userErrors;
          
          // Check if it's a duplicate error (in case our check missed it)
          if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('in use'))) {
            totalSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipped (exists): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
            }
          }
          // Check if it's an access denied error (common for system/protected metafields)
          else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
            totalSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipped (access denied): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
            }
          }
          // Check if it's a pinned limit error (Shopify limit of 20 pinned definitions)
          else if (errors.some(e => e.message.includes('Limit of') && e.message.includes('pinned'))) {
            totalSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipped (pinned limit): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
            }
          } else {
            if (verbose) {
              console.log(chalk.red(`    Failed: ${definition.namespace}.${definition.key} (${definition.ownerType}) [GID: ${definition.id}]`));
              errors.forEach(error => {
                console.log(chalk.red(`      Error: ${error.message} (field: ${error.field || 'unknown'})`));
              });
            }
            throw new Error(errors.map(e => e.message).join(', '));
          }
        } else {
          totalCreated++;
          totalApplied++;
          if (verbose) {
            console.log(chalk.green(`    Created: ${definition.namespace}.${definition.key} (${definition.ownerType})`));
          }
        }
        
      } catch (error) {
        // Check if it's an access denied error at the GraphQL level
        if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
          totalSkipped++;
          if (verbose) {
            console.log(chalk.gray(`    Skipped (access denied): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
          }
        } else {
          totalErrors++;
          console.error(chalk.red(`    Error creating metafield definition ${definition.namespace}.${definition.key}: ${error.message}`));
        }
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} metafield definitions`));
    if (totalCreated > 0) {
      console.log(chalk.green(`    Created: ${totalCreated}`));
    }
    if (totalSkipped > 0) {
      console.log(chalk.gray(`    Skipped (existing): ${totalSkipped}`));
    }
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
    }
    
    return {
      applied: totalApplied,
      created: totalCreated,
      skipped: totalSkipped,
      errors: totalErrors
    };
  }
  
  async applyMetaobjectDefinitions(verbose = false) {
    console.log(chalk.cyan('Applying metaobject definitions to target...'));
    
    const definitions = this.db.getSourceMetaobjectDefinitions();
    let totalApplied = 0;
    let totalCreated = 0;
    let totalSkipped = 0;
    let totalErrors = 0;
    
    // Sort definitions by dependencies (definitions that reference others go last)
    const sortedDefinitions = this.sortMetaobjectDefinitionsByDependencies(definitions);
    
    if (verbose && sortedDefinitions.length !== definitions.length) {
      console.log(chalk.gray(`    Sorted ${sortedDefinitions.length} definitions by dependencies`));
    }
    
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
            console.log(chalk.gray(`    Mapped GID: ${sourceDefinition.id} -> ${def.id} (${def.type})`));
          }
        }
      }
      
      if (verbose && existingDefinitions.size > 0) {
        console.log(chalk.gray(`    Found ${existingDefinitions.size} existing metaobject definitions in target`));
      }
    } catch (error) {
      if (verbose) {
        console.log(chalk.gray(`    Could not query existing metaobject definitions`));
      }
    }
    
    for (const definition of sortedDefinitions) {
      // Skip if already exists
      if (existingDefinitions.has(definition.type)) {
        totalSkipped++;
        if (verbose) {
          console.log(chalk.gray(`    Skipped (exists): ${definition.name} (${definition.type})`));
        }
        continue;
      }
      if (verbose) {
        console.log(chalk.cyan(`    Applying: ${definition.name} (${definition.type}) [GID: ${definition.id}]`));
        if (definition.fieldDefinitions && definition.fieldDefinitions.length > 0) {
          definition.fieldDefinitions.forEach((field, index) => {
            console.log(chalk.gray(`      Field ${index}: ${field.key} (${field.type?.name || 'unknown type'})`));
            if (field.validations && field.validations.length > 0) {
              field.validations.forEach(validation => {
                console.log(chalk.gray(`        Validation: ${validation.name} = ${validation.value}`));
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
        
        const result = await this.targetClient.request(CREATE_METAOBJECT_DEFINITION, {
          variables: { definition: input }
        });
        
        if (result.data.metaobjectDefinitionCreate.userErrors.length > 0) {
          const errors = result.data.metaobjectDefinitionCreate.userErrors;
          
          // Check if it's a duplicate error
          if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('already been taken'))) {
            totalSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipped (exists): ${definition.name} (${definition.type})`));
            }
          }
          // Check if it's an access denied error
          else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
            totalSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipped (access denied): ${definition.name} (${definition.type})`));
            }
          }
          // Check if it's a validation dependency error (metaobject reference not found)
          else if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
            totalSkipped++;
            const validationError = errors.find(e => e.message.includes('Validations must be a valid metaobject definition'));
            if (verbose) {
              console.log(chalk.gray(`    Skipped (missing dependency): ${definition.name} (${definition.type}) - ${validationError.field || 'unknown field'}`));
            }
          } else {
            if (verbose) {
              console.log(chalk.red(`    Failed: ${definition.name} (${definition.type}) [GID: ${definition.id}]`));
              errors.forEach(error => {
                console.log(chalk.red(`      Error: ${error.message} (field: ${error.field || 'unknown'})`));
              });
            }
            throw new Error(errors.map(e => e.message).join(', '));
          }
        } else {
          totalCreated++;
          totalApplied++;
          
          // Update GID mapping for newly created definition
          if (result.data.metaobjectDefinitionCreate.metaobjectDefinition && definition.id) {
            const newTargetGid = result.data.metaobjectDefinitionCreate.metaobjectDefinition.id;
            if (newTargetGid) {
              gidMapping.set(definition.id, newTargetGid);
              if (verbose) {
                console.log(chalk.green(`    Created: ${definition.name} (${definition.type})`));
                console.log(chalk.gray(`      Mapped new GID: ${definition.id} -> ${newTargetGid}`));
              }
            }
          } else if (verbose) {
            console.log(chalk.green(`    Created: ${definition.name} (${definition.type})`));
          }
        }
        
      } catch (error) {
        // Check if it's an access denied error at the GraphQL level
        if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
          totalSkipped++;
          if (verbose) {
            console.log(chalk.gray(`    Skipped (access denied): ${definition.name} (${definition.type})`));
          }
        } else {
          totalErrors++;
          console.error(chalk.red(`    Error creating metaobject definition ${definition.type}: ${error.message}`));
        }
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} metaobject definitions`));
    if (totalCreated > 0) {
      console.log(chalk.green(`    Created: ${totalCreated}`));
    }
    if (totalSkipped > 0) {
      console.log(chalk.gray(`    Skipped (existing): ${totalSkipped}`));
    }
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
    }
    
    return {
      applied: totalApplied,
      created: totalCreated,
      skipped: totalSkipped,
      errors: totalErrors
    };
  }
  
  async apply(verbose = false) {
    const metafieldResults = await this.applyMetafieldDefinitions(verbose);
    const metaobjectResults = await this.applyMetaobjectDefinitions(verbose);
    
    return {
      metafieldDefinitions: metafieldResults,
      metaobjectDefinitions: metaobjectResults
    };
  }
}