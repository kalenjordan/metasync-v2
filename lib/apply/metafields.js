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

export class MetafieldDefinitionsApply {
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
    
    // First, get all metaobject definitions to build GID mapping for validations
    const metaobjectDefinitions = this.db.getSourceMetaobjectDefinitions();
    const metaobjectGidMapping = new Map(); // source type -> target GID
    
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
        // Map by type for metafield validations
        metaobjectGidMapping.set(def.type, def.id);
      }
    } catch (error) {
      if (verbose) {
        console.log(chalk.gray(`    Could not query metaobject definitions for mapping`));
      }
    }
    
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
        console.log(chalk.gray(`    Skipped (exists): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
        totalSkipped++;
        continue;
      }
      
      // Always log what we're processing (like metaobject definitions do)
      console.log(chalk.cyan(`    Processing: ${definition.namespace}.${definition.key} (${definition.ownerType})`));
      
      // Build input object outside try block so it's available in catch
      const input = {
        namespace: definition.namespace,
        key: definition.key,
        name: definition.name,
        description: definition.description,
        ownerType: definition.ownerType,
        type: definition.type.name
      };
      
      // Add validations if present, mapping metaobject definition GIDs
      if (definition.validations && definition.validations.length > 0) {
        input.validations = definition.validations.map(v => {
          // If this is a metaobject definition validation, try to map it
          if (v.name === 'metaobject_definition_id' && v.value) {
            // Find the source metaobject definition that matches this GID
            const sourceMetaobject = metaobjectDefinitions.find(def => def.id === v.value);
            if (sourceMetaobject) {
              const targetGid = metaobjectGidMapping.get(sourceMetaobject.type);
              if (targetGid) {
                if (verbose) {
                  console.log(chalk.gray(`      Mapped metaobject GID: ${v.value} (${sourceMetaobject.type}) -> ${targetGid}`));
                }
                return {
                  name: v.name,
                  value: targetGid
                };
              } else {
                console.log(chalk.yellow(`      Warning: Could not find target metaobject definition for ${sourceMetaobject.type}`));
                // Skip this validation if we can't map it
                return null;
              }
            }
          }
          return {
            name: v.name,
            value: v.value
          };
        }).filter(v => v !== null); // Remove null validations
      }
      
      // Add pin position if present (but we'll handle pinned limit errors gracefully)
      if (definition.pinnedPosition) {
        input.pin = true;
      }
      
      try {
        const result = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
          variables: { definition: input }
        });
        
        if (result.data.metafieldDefinitionCreate.userErrors.length > 0) {
          const errors = result.data.metafieldDefinitionCreate.userErrors;
          
          // Check if it's a duplicate error (in case our check missed it)
          if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('in use') || e.message.includes('Key is in use'))) {
            console.log(chalk.gray(`      Skipped (already exists)`));
            totalSkipped++;
          }
          // Check if it's an access denied error (common for system/protected metafields)
          else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
            console.log(chalk.gray(`      Skipped (access denied)`));
            totalSkipped++;
          }
          // Check if it's a pinned limit error (Shopify limit of 20 pinned definitions)
          else if (errors.some(e => e.message.includes('Limit of') && e.message.includes('pinned'))) {
            console.log(chalk.yellow(`      Skipped (pinned limit reached) - Creating without pin`));
            // Retry without pinning
            delete input.pin;
            const retryResult = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
              variables: { definition: input }
            });
            
            if (retryResult.data.metafieldDefinitionCreate.userErrors.length > 0) {
              const retryErrors = retryResult.data.metafieldDefinitionCreate.userErrors;
              console.log(chalk.red(`      ✗ Failed after retry`));
              retryErrors.forEach(error => {
                console.log(chalk.red(`        ${error.message}`));
              });
              totalErrors++;
            } else {
              console.log(chalk.green(`      ✓ Created (unpinned)`));
              totalCreated++;
              totalApplied++;
            }
          }
          // Check if it's a validation error for metaobject references
          else if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
            console.log(chalk.yellow(`      Skipped (metaobject reference not found) - Creating without validation`));
            // Retry without the problematic validation
            delete input.validations;
            const retryResult = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
              variables: { definition: input }
            });
            
            if (retryResult.data.metafieldDefinitionCreate.userErrors.length > 0) {
              const retryErrors = retryResult.data.metafieldDefinitionCreate.userErrors;
              console.log(chalk.red(`      ✗ Failed after retry`));
              retryErrors.forEach(error => {
                console.log(chalk.red(`        ${error.message}`));
              });
              totalErrors++;
            } else {
              console.log(chalk.green(`      ✓ Created (without validation)`));
              totalCreated++;
              totalApplied++;
            }
          } else {
            console.log(chalk.red(`      ✗ Failed`));
            errors.forEach(error => {
              console.log(chalk.red(`        ${error.message}`));
            });
            totalErrors++;
          }
        } else {
          console.log(chalk.green(`      ✓ Created`));
          totalCreated++;
          totalApplied++;
        }
        
      } catch (error) {
        // Check if it's an access denied error at the GraphQL level
        if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
          console.log(chalk.gray(`      Skipped (access denied)`));
          totalSkipped++;
        }
        // Check if it's a "Key is in use" error (definition already exists)
        else if (error.message.includes('Key is in use') || error.message.includes('in use for')) {
          console.log(chalk.gray(`      Skipped (already exists)`));
          totalSkipped++;
        }
        // Check if it's a pinned limit error thrown at GraphQL level
        else if (error.message.includes('Limit of') && error.message.includes('pinned')) {
          console.log(chalk.yellow(`      Skipped (pinned limit reached) - Creating without pin`));
          // Retry without pinning
          delete input.pin;
          try {
            const retryResult = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
              variables: { definition: input }
            });
            
            if (retryResult.data.metafieldDefinitionCreate.userErrors.length > 0) {
              const retryErrors = retryResult.data.metafieldDefinitionCreate.userErrors;
              
              // Check for validation errors on retry
              if (retryErrors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
                console.log(chalk.yellow(`        Also has invalid metaobject reference - Creating without validation`));
                delete input.validations;
                const finalRetry = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
                  variables: { definition: input }
                });
                
                if (finalRetry.data.metafieldDefinitionCreate.userErrors.length > 0) {
                  console.log(chalk.red(`      ✗ Failed after final retry`));
                  finalRetry.data.metafieldDefinitionCreate.userErrors.forEach(error => {
                    console.log(chalk.red(`        ${error.message}`));
                  });
                  totalErrors++;
                } else {
                  console.log(chalk.green(`      ✓ Created (unpinned, without validation)`));
                  totalCreated++;
                  totalApplied++;
                }
              } else {
                console.log(chalk.red(`      ✗ Failed after retry`));
                retryErrors.forEach(error => {
                  console.log(chalk.red(`        ${error.message}`));
                });
                totalErrors++;
              }
            } else {
              console.log(chalk.green(`      ✓ Created (unpinned)`));
              totalCreated++;
              totalApplied++;
            }
          } catch (retryError) {
            console.log(chalk.red(`      ✗ Error on retry: ${retryError.message}`));
            totalErrors++;
          }
        }
        // Check if it's a validation error thrown at GraphQL level
        else if (error.message.includes('Validations must be a valid metaobject definition')) {
          console.log(chalk.yellow(`      Skipped (metaobject reference not found) - Creating without validation`));
          // Retry without the problematic validation
          delete input.validations;
          try {
            const retryResult = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
              variables: { definition: input }
            });
            
            if (retryResult.data.metafieldDefinitionCreate.userErrors.length > 0) {
              const retryErrors = retryResult.data.metafieldDefinitionCreate.userErrors;
              console.log(chalk.red(`      ✗ Failed after retry`));
              retryErrors.forEach(error => {
                console.log(chalk.red(`        ${error.message}`));
              });
              totalErrors++;
            } else {
              console.log(chalk.green(`      ✓ Created (without validation)`));
              totalCreated++;
              totalApplied++;
            }
          } catch (retryError) {
            console.log(chalk.red(`      ✗ Error on retry: ${retryError.message}`));
            totalErrors++;
          }
        } else {
          console.log(chalk.red(`      ✗ Error: ${error.message}`));
          totalErrors++;
        }
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} metafield definitions`));
    if (totalCreated > 0) {
      console.log(chalk.green(`    Created: ${totalCreated}`));
    }
    if (totalSkipped > 0) {
      console.log(chalk.gray(`    Skipped: ${totalSkipped}`));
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
}