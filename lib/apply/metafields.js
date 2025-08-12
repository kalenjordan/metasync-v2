import chalk from 'chalk';
import { handleError, handleGraphQLErrors, SyncError } from '../utils/error-handler.js';

const GET_METAFIELD_DEFINITIONS = `
  query GetMetafieldDefinitions($namespace: String!, $ownerType: MetafieldOwnerType!, $first: Int!) {
    metafieldDefinitions(namespace: $namespace, ownerType: $ownerType, first: $first) {
      edges {
        node {
          id
          namespace
          key
          name
          pinnedPosition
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

const UPDATE_METAFIELD_DEFINITION = `
  mutation UpdateMetafieldDefinition($definition: MetafieldDefinitionUpdateInput!) {
    metafieldDefinitionUpdate(definition: $definition) {
      updatedDefinition {
        id
        namespace
        key
        name
        pinnedPosition
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const PIN_METAFIELD_DEFINITION = `
  mutation PinMetafieldDefinition($definitionId: ID!) {
    metafieldDefinitionPin(definitionId: $definitionId) {
      pinnedDefinition {
        id
        key
        pinnedPosition
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UNPIN_METAFIELD_DEFINITION = `
  mutation UnpinMetafieldDefinition($definitionId: ID!) {
    metafieldDefinitionUnpin(definitionId: $definitionId) {
      unpinnedDefinition {
        id
        key
        pinnedPosition
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export class MetafieldDefinitionsApply {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  async applyMetafieldDefinitions(verbose = false, forceUpdate = false) {
    console.log(chalk.cyan('  Applying metafield definitions...'));
    
    let definitions = this.db.getSourceMetafieldDefinitions();
    
    // Sort definitions so pinned ones come first, ordered by pinnedPosition
    definitions = definitions.sort((a, b) => {
      // Both have pinnedPosition - sort by position
      if (a.pinnedPosition !== null && a.pinnedPosition !== undefined &&
          b.pinnedPosition !== null && b.pinnedPosition !== undefined) {
        return a.pinnedPosition - b.pinnedPosition;
      }
      // Only a has pinnedPosition - a comes first
      if (a.pinnedPosition !== null && a.pinnedPosition !== undefined) {
        return -1;
      }
      // Only b has pinnedPosition - b comes first
      if (b.pinnedPosition !== null && b.pinnedPosition !== undefined) {
        return 1;
      }
      // Neither has pinnedPosition - maintain original order
      return 0;
    });
    
    let totalApplied = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalSkipped = 0;
    let totalErrors = 0;
    let currentlyPinnedCount = 0; // Will be counted when we check existing definitions
    let pinnedCount = 0; // Will be set after we count existing pinned
    let totalPinned = 0;
    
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
    
    // Use pre-computed mappings if available
    const existingDefinitions = new Map();
    
    if (this.skipAutoMapping) {
      // Use pre-computed mappings from database
      for (const definition of definitions) {
        const mapping = this.db.getMetafieldDefinitionMapping(
          definition.namespace,
          definition.key,
          definition.ownerType
        );
        
        if (mapping) {
          const key = `${definition.namespace}.${definition.key}_${definition.ownerType}`;
          existingDefinitions.set(key, {
            id: mapping.target_gid,
            namespace: definition.namespace,
            key: definition.key,
            pinnedPosition: mapping.handle ? parseInt(mapping.handle) : null
          });
          
          // Count currently pinned definitions
          if (mapping.handle) {
            currentlyPinnedCount++;
          }
        }
      }
    } else {
      // Legacy: load existing definitions from target (for backward compatibility)
      // Group definitions by namespace and owner type for efficient checking
      const definitionGroups = {};
      for (const def of definitions) {
        const groupKey = `${def.namespace}:::${def.ownerType}`; // Use ::: as separator since namespace can contain underscores
        if (!definitionGroups[groupKey]) {
          definitionGroups[groupKey] = [];
        }
        definitionGroups[groupKey].push(def);
      }
      
      // Show loading message while checking existing definitions
      process.stdout.write(chalk.gray('    Loading existing definitions from target...'));
      
      for (const groupKey in definitionGroups) {
        const [namespace, ownerType] = groupKey.split(':::');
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
            const key = `${def.namespace}.${def.key}_${ownerType}`;
            existingDefinitions.set(key, def);
            
            // Count currently pinned definitions
            if (def.pinnedPosition !== null && def.pinnedPosition !== undefined) {
              currentlyPinnedCount++;
            }
          }
        } catch (error) {
          // If we can't query, log the actual error for debugging
          console.log(chalk.gray(`\n    Could not query existing definitions for ${namespace} (${ownerType}): ${error.message}`));
        }
      }
      
      // Clear the loading message before starting main loop
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
    
    // Set the pinned count after we've counted existing pinned definitions
    pinnedCount = currentlyPinnedCount;
    
    let processedCount = 0;
    const totalCount = definitions.length;
    
    for (const definition of definitions) {
      processedCount++;
      const defKey = `${definition.namespace}.${definition.key}_${definition.ownerType}`;
      
      // Show progress inline - always update for every item
      const progressText = `  Processing (${processedCount}/${totalCount}): ${definition.namespace}.${definition.key}`;
      process.stdout.write('\r' + chalk.gray(progressText.substring(0, 80).padEnd(80)));
      
      // Add a tiny delay so the progress is visible (optional - remove if too slow)
      // await new Promise(resolve => setTimeout(resolve, 10));
      
      // Check if already exists
      const existingDef = existingDefinitions.get(defKey);
      
      if (existingDef && !forceUpdate) {
        // If exists and has different pin status, handle pinning separately
        const shouldBePinned = definition.pinnedPosition !== null && definition.pinnedPosition !== undefined;
        const currentlyPinned = existingDef.pinnedPosition !== null;
        
        if (shouldBePinned !== currentlyPinned) {
          if (shouldBePinned) {
            // Check if we're already at the limit
            if (pinnedCount >= 20) {
              // Don't even try to pin, just log once if this is the first time we hit the limit
              if (pinnedCount === 20) {
                process.stdout.write('\r' + ' '.repeat(80) + '\r');
                console.log(chalk.gray(`  Note: Pinned limit reached (20 max) - remaining definitions won't be pinned`));
                pinnedCount++; // Increment so we don't log this message again
                // Restore progress line
                process.stdout.write(chalk.gray(progressText.substring(0, 80).padEnd(80)));
              }
            } else {
              // Try to pin it
              try {
                const pinResult = await this.targetClient.request(PIN_METAFIELD_DEFINITION, {
                  variables: { definitionId: existingDef.id }
                });
                
                if (pinResult.data.metafieldDefinitionPin.userErrors.length > 0) {
                  const errorResult = handleGraphQLErrors(
                    pinResult.data.metafieldDefinitionPin.userErrors,
                    'pinning metafield definition',
                    definition
                  );
                  
                  if (errorResult.type === 'warning') {
                    // Just a warning for pinned limit
                    process.stdout.write('\r' + ' '.repeat(80) + '\r');
                    console.log(chalk.gray(`  Note: ${errorResult.message}`));
                    // Restore progress line
                    process.stdout.write(chalk.gray(progressText.substring(0, 80).padEnd(80)));
                  } else if (errorResult.type === 'error') {
                    // This is a real error - stop processing
                    throw new SyncError(
                      `Failed to pin ${definition.namespace}.${definition.key}: ${errorResult.message}`,
                      { definition, errors: errorResult.errors }
                    );
                  }
                } else {
                  pinnedCount++;
                  totalPinned++;
                }
              } catch (error) {
                // Check if it's a pin limit error
                if (error.message && (error.message.includes('Limit of') && error.message.includes('pinned'))) {
                  // Just log a gray message and continue
                  process.stdout.write('\r' + ' '.repeat(80) + '\r');
                  console.log(chalk.gray(`    Could not pin ${definition.namespace}.${definition.key}: Pin limit reached`));
                  // Restore progress line
                  process.stdout.write(chalk.gray(progressText.substring(0, 80).padEnd(80)));
                } else if (error instanceof SyncError) {
                  handleError(error, 'PIN_METAFIELD_DEFINITION', definition);
                } else {
                  const enhancedMessage = `Failed to pin metafield definition:\n` +
                    `  Namespace: ${definition.namespace}\n` +
                    `  Key: ${definition.key}\n` +
                    `  Name: ${definition.name}\n` +
                    `  Owner Type: ${definition.ownerType}\n` +
                    `  ID: ${definition.id || 'N/A'}\n` +
                    `\nError: ${error.message}`;
                  handleError(
                    new SyncError(enhancedMessage, { definition }),
                    'PIN_METAFIELD_DEFINITION',
                    definition
                  );
                }
              }
            }
          } else if (!shouldBePinned && currentlyPinned) {
            // Unpin it
            try {
              const unpinResult = await this.targetClient.request(UNPIN_METAFIELD_DEFINITION, {
                variables: { definitionId: existingDef.id }
              });
              
              if (unpinResult.data.metafieldDefinitionUnpin.userErrors.length > 0) {
                process.stdout.write('\r' + ' '.repeat(80) + '\r');
                console.log(chalk.red(`\n❌ Error unpinning ${definition.namespace}.${definition.key}:`));
                console.log(chalk.red(`   ${unpinResult.data.metafieldDefinitionUnpin.userErrors[0].message}`));
              }
            } catch (error) {
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.red(`\n❌ Error unpinning ${definition.namespace}.${definition.key}: ${error.message}`));
            }
          } else {
            totalSkipped++;
          }
        } else {
          totalSkipped++;
        }
        continue;
      }
      
      // Don't log individual processing unless verbose
      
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
        let hadMappingWarning = false;
        input.validations = definition.validations.map(v => {
          // If this is a metaobject definition validation, try to map it
          if (v.name === 'metaobject_definition_id' && v.value) {
            // Find the source metaobject definition that matches this GID
            const sourceMetaobject = metaobjectDefinitions.find(def => def.id === v.value);
            if (sourceMetaobject) {
              const targetGid = metaobjectGidMapping.get(sourceMetaobject.type);
              if (targetGid) {
                return {
                  name: v.name,
                  value: targetGid
                };
              } else {
                hadMappingWarning = true;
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
        
        // Log warning after the map if needed
        if (hadMappingWarning && verbose) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          console.log(chalk.yellow(`    Warning: Could not map some metaobject validations for ${definition.namespace}.${definition.key}`));
          // Restore progress line
          process.stdout.write(chalk.gray(progressText.substring(0, 80).padEnd(80)));
        }
      }
      
      // Add pin position if present (but we'll handle pinned limit errors gracefully)
      if (definition.pinnedPosition !== null && definition.pinnedPosition !== undefined) {
        // Only try to pin if we haven't hit the limit yet
        if (pinnedCount < 20) {
          input.pin = true;
          if (verbose) {
            console.log(chalk.gray(`      Will pin at position ${definition.pinnedPosition} (${pinnedCount + 1} of max 20)`));
          }
        } else {
          if (verbose) {
            console.log(chalk.yellow(`      Skipping pin (limit of 20 reached, original position was ${definition.pinnedPosition})`));
          }
        }
      }
      
      try {
        const result = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
          variables: { definition: input }
        });
        
        if (result.data.metafieldDefinitionCreate.userErrors.length > 0) {
          const errors = result.data.metafieldDefinitionCreate.userErrors;
          
          // Check if it's a duplicate error (in case our check missed it)
          if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('in use') || e.message.includes('Key is in use'))) {
            if (verbose) {
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.gray(`    Skipped (already exists): ${definition.namespace}.${definition.key}`));
            }
            totalSkipped++;
          }
          // Check if it's an access denied error (common for system/protected metafields)
          else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
            if (verbose) {
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.gray(`    Skipped (access denied): ${definition.namespace}.${definition.key}`));
            }
            totalSkipped++;
          }
          // Check if it's a pinned limit error (Shopify limit of 20 pinned definitions)
          else if (errors.some(e => e.message.includes('Limit of') && e.message.includes('pinned'))) {
            // Silently retry without pinning
            // Retry without pinning
            delete input.pin;
            const retryResult = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
              variables: { definition: input }
            });
            
            if (retryResult.data.metafieldDefinitionCreate.userErrors.length > 0) {
              const retryErrors = retryResult.data.metafieldDefinitionCreate.userErrors;
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.red(`\n❌ Failed to create ${definition.namespace}.${definition.key}:`));
              retryErrors.forEach(error => {
                console.log(chalk.red(`   ${error.message}`));
              });
              totalErrors++;
            } else {
              totalCreated++;
              totalApplied++;
            }
          }
          // Check if it's a validation error for metaobject references
          else if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
            // Skipped metaobject validation - retry without validation
            // Retry without the problematic validation
            delete input.validations;
            const retryResult = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
              variables: { definition: input }
            });
            
            if (retryResult.data.metafieldDefinitionCreate.userErrors.length > 0) {
              const retryErrors = retryResult.data.metafieldDefinitionCreate.userErrors;
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.red(`\n❌ Failed to create ${definition.namespace}.${definition.key}:`));
              retryErrors.forEach(error => {
                console.log(chalk.red(`   ${error.message}`));
              });
              totalErrors++;
            } else {
              // Successfully created without validation
              totalCreated++;
              totalApplied++;
            }
          } else {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.red(`  ✗ Failed: ${definition.namespace}.${definition.key}`));
            errors.forEach(error => {
              console.log(chalk.red(`    ${error.message}`));
            });
            totalErrors++;
          }
        } else {
          totalCreated++;
          totalApplied++;
          // Track successful pins
          if (input.pin) {
            pinnedCount++;
            totalPinned++;
          }
        }
        
      } catch (error) {
        // Check if it's an access denied error at the GraphQL level
        if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
          if (verbose) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.gray(`    Skipped (access denied): ${definition.namespace}.${definition.key}`));
          }
          totalSkipped++;
        }
        // Check if it's a "Key is in use" error (definition already exists)
        else if (error.message.includes('Key is in use') || error.message.includes('in use for')) {
          if (verbose) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.gray(`    Skipped (already exists): ${definition.namespace}.${definition.key}`));
          }
          totalSkipped++;
        }
        // Check if it's a pinned limit error thrown at GraphQL level
        else if (error.message.includes('Limit of') && error.message.includes('pinned')) {
          // Silently retry without pinning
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
                // Also has invalid metaobject reference - retry without validation
                delete input.validations;
                const finalRetry = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
                  variables: { definition: input }
                });
                
                if (finalRetry.data.metafieldDefinitionCreate.userErrors.length > 0) {
                  process.stdout.write('\r' + ' '.repeat(80) + '\r');
                  console.log(chalk.red(`  ✗ Failed after final retry: ${definition.namespace}.${definition.key}`));
                  finalRetry.data.metafieldDefinitionCreate.userErrors.forEach(error => {
                    console.log(chalk.red(`    ${error.message}`));
                  });
                  totalErrors++;
                } else {
                  totalCreated++;
                  totalApplied++;
                }
              } else {
                console.log(chalk.red(`\n❌ Error creating ${definition.namespace}.${definition.key}:`));
                retryErrors.forEach(error => {
                  console.log(chalk.red(`   ${error.message}`));
                });
                totalErrors++;
              }
            } else {
              totalCreated++;
              totalApplied++;
            }
          } catch (retryError) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.red(`  ✗ Error on retry for ${definition.namespace}.${definition.key}: ${retryError.message}`));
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
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.red(`\n❌ Failed to create ${definition.namespace}.${definition.key}:`));
              retryErrors.forEach(error => {
                console.log(chalk.red(`   ${error.message}`));
              });
              totalErrors++;
            } else {
              // Successfully created without validation
              totalCreated++;
              totalApplied++;
            }
          } catch (retryError) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.red(`  ✗ Error on retry for ${definition.namespace}.${definition.key}: ${retryError.message}`));
            totalErrors++;
          }
        } else {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          console.log(chalk.red(`  ✗ Error: ${definition.namespace}.${definition.key}: ${error.message}`));
          totalErrors++;
        }
      }
    }
    
    // Clear the progress line
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} metafield definitions`));
    if (totalCreated > 0) {
      console.log(chalk.green(`  Created: ${totalCreated}`));
    }
    if (totalUpdated > 0) {
      console.log(chalk.blue(`  Updated: ${totalUpdated}`));
    }
    if (totalPinned > 0) {
      console.log(chalk.cyan(`    Pinned: ${totalPinned}`));
    }
    if (totalSkipped > 0) {
      console.log(chalk.gray(`  Skipped: ${totalSkipped}`));
    }
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
    }
    
    return {
      applied: totalApplied,
      created: totalCreated,
      updated: totalUpdated,
      pinned: totalPinned,
      skipped: totalSkipped,
      errors: totalErrors
    };
  }
}