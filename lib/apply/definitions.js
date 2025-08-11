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
  
  // Recursively apply metaobject definition and its dependencies
  async applyMetaobjectDefinitionWithDependencies(definition, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose = false) {
    // If already applied, return success
    if (appliedDefinitions.has(definition.type)) {
      return { success: true, created: false, skipped: true };
    }
    
    // If exists in target, mark as applied and return
    if (existingDefinitions.has(definition.type)) {
      appliedDefinitions.add(definition.type);
      return { success: true, created: false, skipped: true };
    }
    
    if (verbose) {
      console.log(chalk.cyan(`    Resolving dependencies for: ${definition.name} (${definition.type})`));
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
                  console.log(chalk.yellow(`      Dependency needed: ${dependencyDef.name} (${dependencyDef.type})`));
                }
                
                // Recursively apply the dependency first
                const depResult = await this.applyMetaobjectDefinitionWithDependencies(
                  dependencyDef, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
                );
                
                if (!depResult.success) {
                  if (verbose) {
                    console.log(chalk.red(`      Failed to create dependency: ${dependencyDef.type}`));
                  }
                  return { success: false, created: false, skipped: false };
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
      console.log(chalk.cyan(`    Creating: ${definition.name} (${definition.type}) [GID: ${definition.id}]`));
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
          if (verbose) {
            console.log(chalk.gray(`    Skipped (exists): ${definition.name} (${definition.type})`));
          }
          return { success: true, created: false, skipped: true };
        }
        // Check if it's an access denied error
        else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
          if (verbose) {
            console.log(chalk.gray(`    Skipped (access denied): ${definition.name} (${definition.type})`));
          }
          return { success: true, created: false, skipped: true };
        }
        // Check if it's a validation dependency error (metaobject reference not found)
        else if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
          const validationError = errors.find(e => e.message.includes('Validations must be a valid metaobject definition'));
          if (verbose) {
            console.log(chalk.gray(`    Skipped (missing dependency): ${definition.name} (${definition.type}) - ${validationError.field || 'unknown field'}`));
          }
          return { success: true, created: false, skipped: true };
        } else {
          if (verbose) {
            console.log(chalk.red(`    Failed: ${definition.name} (${definition.type}) [GID: ${definition.id}]`));
            errors.forEach(error => {
              console.log(chalk.red(`      Error: ${error.message} (field: ${error.field || 'unknown'})`));
            });
          }
          return { success: false, created: false, skipped: false };
        }
      } else {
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
        
        return { success: true, created: true, skipped: false };
      }
      
    } catch (error) {
      // Check if it's an access denied error at the GraphQL level
      if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
        if (verbose) {
          console.log(chalk.gray(`    Skipped (access denied): ${definition.name} (${definition.type})`));
        }
        return { success: true, created: false, skipped: true };
      } else {
        if (verbose) {
          console.log(chalk.red(`    Error: ${definition.name} (${definition.type}) - ${error.message}`));
        }
        return { success: false, created: false, skipped: false };
      }
    }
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
    
    // Track applied definitions to avoid duplicates
    const appliedDefinitions = new Set();
    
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
          totalApplied++;
          if (result.created) {
            totalCreated++;
          } else if (result.skipped) {
            totalSkipped++;
          }
          appliedDefinitions.add(definition.type);
        } else {
          totalErrors++;
        }
      } catch (error) {
        totalErrors++;
        console.error(chalk.red(`    Error applying metaobject definition ${definition.type}: ${error.message}`));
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