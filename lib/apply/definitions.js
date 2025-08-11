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

const CREATE_METAOBJECT_DEFINITION = `
  mutation CreateMetaobjectDefinition($definition: MetaobjectDefinitionCreateInput!) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition {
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
        
        // Add pin position if present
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
          } else {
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
        totalErrors++;
        console.error(chalk.red(`    Error creating metafield definition ${definition.namespace}.${definition.key}: ${error.message}`));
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
    
    for (const definition of definitions) {
      try {
        const input = {
          type: definition.type,
          name: definition.name,
          description: definition.description
        };
        
        // Add field definitions
        if (definition.fieldDefinitions && definition.fieldDefinitions.length > 0) {
          input.fieldDefinitions = definition.fieldDefinitions.map(field => ({
            key: field.key,
            name: field.name,
            description: field.description,
            required: field.required,
            type: field.type.name,
            validations: field.validations
          }));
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
          if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate'))) {
            totalSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipped (exists): ${definition.name} (${definition.type})`));
            }
          } else {
            throw new Error(errors.map(e => e.message).join(', '));
          }
        } else {
          totalCreated++;
          totalApplied++;
          if (verbose) {
            console.log(chalk.green(`    Created: ${definition.name} (${definition.type})`));
          }
        }
        
      } catch (error) {
        totalErrors++;
        console.error(chalk.red(`    Error creating metaobject definition ${definition.type}: ${error.message}`));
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