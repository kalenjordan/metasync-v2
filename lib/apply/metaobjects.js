import chalk from 'chalk';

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
      console.log(chalk.gray(`    Skipped (exists): ${definition.name} (${definition.type})`));
      appliedDefinitions.add(definition.type);
      return { success: true, created: false, skipped: true, skipReason: 'exists' };
    }
    
    console.log(chalk.cyan(`    Processing: ${definition.name} (${definition.type})`));
    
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
                console.log(chalk.yellow(`      → Dependency needed: ${dependencyDef.name} (${dependencyDef.type})`));
                
                // Recursively apply the dependency first
                const depResult = await this.applyMetaobjectDefinitionWithDependencies(
                  dependencyDef, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
                );
                
                if (!depResult.success) {
                  console.log(chalk.red(`      ✗ Failed to create dependency: ${dependencyDef.type}`));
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
    console.log(chalk.blue(`      Creating: ${definition.name} (${definition.type})`));
    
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
      
      const result = await this.targetClient.request(CREATE_METAOBJECT_DEFINITION, {
        variables: { definition: input }
      });
      
      if (result.data.metaobjectDefinitionCreate.userErrors.length > 0) {
        const errors = result.data.metaobjectDefinitionCreate.userErrors;
        
        // Check if it's a duplicate error
        if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('already been taken'))) {
          console.log(chalk.gray(`        Skipped (already exists)`));
          return { success: true, created: false, skipped: true, skipReason: 'duplicate' };
        }
        // Check if it's an access denied error
        else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
          console.log(chalk.gray(`        Skipped (access denied)`));
          return { success: true, created: false, skipped: true, skipReason: 'access_denied' };
        }
        // Check if it's a validation dependency error (metaobject reference not found)
        else if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
          const validationError = errors.find(e => e.message.includes('Validations must be a valid metaobject definition'));
          console.log(chalk.yellow(`        Skipped (missing dependency) - ${validationError.field || 'unknown field'}`));
          return { success: true, created: false, skipped: true, skipReason: 'missing_dependency' };
        } else {
          console.log(chalk.red(`        ✗ Failed: ${definition.name} (${definition.type})`));
          errors.forEach(error => {
            console.log(chalk.red(`          Error: ${error.message} (field: ${error.field || 'unknown'})`));
          });
          return { success: false, created: false, skipped: false, error: errors.map(e => e.message).join(', ') };
        }
      } else {
        // Update GID mapping for newly created definition
        if (result.data.metaobjectDefinitionCreate.metaobjectDefinition && definition.id) {
          const newTargetGid = result.data.metaobjectDefinitionCreate.metaobjectDefinition.id;
          if (newTargetGid) {
            gidMapping.set(definition.id, newTargetGid);
            console.log(chalk.green(`        ✓ Created successfully`));
            if (verbose) {
              console.log(chalk.gray(`          Mapped GID: ${definition.id} → ${newTargetGid}`));
            }
          }
        } else {
          console.log(chalk.green(`        ✓ Created successfully`));
        }
        
        return { success: true, created: true, skipped: false };
      }
      
    } catch (error) {
      // Check if it's an access denied error at the GraphQL level
      if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
        console.log(chalk.gray(`        Skipped (access denied)`));
        return { success: true, created: false, skipped: true, skipReason: 'access_denied' };
      } else {
        console.log(chalk.red(`        ✗ Failed with error: ${error.message}`));
        return { success: false, created: false, skipped: false, error: error.message };
      }
    }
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
          totalApplied++;
          if (result.created) {
            totalCreated++;
          } else if (result.skipped) {
            totalSkipped++;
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
        totalErrors++;
        failedDefinitions.push({
          name: definition.name,
          type: definition.type,
          error: error.message
        });
        console.error(chalk.red(`    Unexpected error: ${definition.type} - ${error.message}`));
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
      errors: totalErrors
    };
  }
}