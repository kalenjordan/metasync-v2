import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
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
        access {
          admin
          storefront
        }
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

export class MetafieldDefinitionsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'metafield definitions');
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  async applyMetafieldDefinitions(verbose = false, forceUpdate = false) {
    return this.standardApply(async () => {
      let definitions = this.db.getSourceMetafieldDefinitions();
      this.notices = [];
    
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
          const pinnedPos = mapping.handle ? parseInt(mapping.handle) : null;
          existingDefinitions.set(key, {
            id: mapping.target_gid,
            namespace: definition.namespace,
            key: definition.key,
            pinnedPosition: pinnedPos
          });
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
      // Don't show loading message
      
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
          }
        } catch (error) {
          // If we can't query, log the actual error for debugging
          if (verbose) {
            console.log(chalk.gray(`\n    Could not query existing definitions for ${namespace} (${ownerType}): ${error.message}`));
          }
        }
      }
    }

    let processedCount = 0;
    const totalCount = definitions.length;

    for (const definition of definitions) {
      processedCount++;
      const defKey = `${definition.namespace}.${definition.key}_${definition.ownerType}`;
      
      if (verbose) {
        const progressText = `    Processing metafield definition (${processedCount}/${totalCount}): ${defKey}`;
        console.log(chalk.gray(progressText));
      }
      
      // Check if already exists
      const existingDef = existingDefinitions.get(defKey);
      
      if (existingDef && !forceUpdate) {
        // Update existing definition with access settings and other fields
        const updateInput = {
          namespace: definition.namespace,
          key: definition.key,
          ownerType: definition.ownerType,
          name: definition.name,
          description: definition.description
        };

        // Add access settings if present
        if (definition.access) {
          updateInput.access = {
            admin: definition.access.admin,
            storefront: definition.access.storefront
          };
        }

        try {
          const updateResult = await this.targetClient.request(UPDATE_METAFIELD_DEFINITION, {
            variables: { definition: updateInput }
          });

          if (updateResult.data.metafieldDefinitionUpdate.userErrors.length > 0) {
            const errors = updateResult.data.metafieldDefinitionUpdate.userErrors;
            if (verbose) {
              console.log(chalk.yellow(`      Update errors: ${errors.map(e => e.message).join(', ')}`));
            }
          } else {
            totalUpdated++;
          }
        } catch (error) {
          if (verbose) {
            console.log(chalk.yellow(`      Failed to update: ${error.message}`));
          }
        }

        // Handle pin/unpin separately
        const shouldBePinned = definition.pinnedPosition !== null && definition.pinnedPosition !== undefined;
        const currentlyPinned = existingDef.pinnedPosition !== null;

        if (shouldBePinned !== currentlyPinned) {
          if (shouldBePinned) {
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
                    // Just a warning for pinned limit - don't log
                  } else if (errorResult.type === 'error') {
                    // This is a real error - stop processing
                    throw new SyncError(
                      `Failed to pin ${definition.namespace}.${definition.key}: ${errorResult.message}`,
                      { definition, errors: errorResult.errors }
                    );
                  }
                } else {
                  totalPinned++;
                }
            } catch (error) {
                // Check if it's a pin limit error
                if (error.message && (error.message.includes('Limit of') && error.message.includes('pinned'))) {
                  // Pin limit reached - add notice and continue
                  const noticeKey = `max-pinned-${definition.ownerType}`;
                  if (!this.notices.some(n => n.includes(noticeKey))) {
                    this.notices.push(`${noticeKey}: Shopify limit of 20 pinned metafield definitions reached for ${definition.ownerType} - some definitions could not be pinned`);
                  }
                  if (verbose) {
                    console.log(chalk.yellow(`      Skipping pin (limit reached for ${definition.ownerType})`));
                  }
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
          }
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

      // Add access settings if present
      if (definition.access) {
        input.access = {
          admin: definition.access.admin,
          storefront: definition.access.storefront
        };
      }

      // Add validations if present, mapping metaobject definition GIDs
      if (definition.validations && definition.validations.length > 0) {
        let missingMetaobject = null;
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
                missingMetaobject = sourceMetaobject.type;
                // Skip this validation if we can't map it
                return null;
              }
            } else {
              // Can't find the source metaobject definition
              missingMetaobject = v.value;
              return null;
            }
          }
          return {
            name: v.name,
            value: v.value
          };
        }).filter(v => v !== null); // Remove null validations
        
        // If we removed a required metaobject validation, skip this definition entirely
        if (missingMetaobject && input.validations.length === 0) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          console.log(chalk.yellow(`    Skipping ${definition.namespace}.${definition.key}: Required metaobject type '${missingMetaobject}' not found in target store`));
          totalUpdated++;
          continue;
        }
      }
      
      // Add pin position if present (Shopify will enforce the 20-pin limit)
      if (definition.pinnedPosition !== null && definition.pinnedPosition !== undefined) {
        input.pin = true;
        if (verbose) {
          console.log(chalk.gray(`      Will pin at position ${definition.pinnedPosition}`));
        }
      }
      
      try {
        let result;
        try {
          result = await this.targetClient.request(CREATE_METAFIELD_DEFINITION, {
            variables: { definition: input }
          });
        } catch (requestError) {
          // Add context to the error before re-throwing
          const validationInfo = input.validations ? 
            `\nValidations attempted: ${JSON.stringify(input.validations, null, 2)}` : '';
          
          throw new SyncError(
            `Failed to create metafield definition ${definition.namespace}.${definition.key} (${definition.ownerType}):\n${requestError.message}${validationInfo}`,
            {
              namespace: definition.namespace,
              key: definition.key,
              ownerType: definition.ownerType,
              type: definition.type?.name,
              validations: input.validations,
              originalError: requestError,
              operation: 'CREATE_METAFIELD_DEFINITION'
            }
          );
        }
        
        if (result.data.metafieldDefinitionCreate.userErrors.length > 0) {
          const errors = result.data.metafieldDefinitionCreate.userErrors;
          
          // Check if it's a duplicate error (in case our check missed it)
          if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('in use') || e.message.includes('Key is in use'))) {
            if (verbose) {
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.gray(`    Skipped (already exists): ${definition.namespace}.${definition.key}`));
            }
            totalUpdated++;
          }
          // Check if it's an access denied error (common for system/protected metafields)
          else if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
            this.notices.push(`Metafield definition '${definition.namespace}.${definition.key}' (${definition.ownerType}) skipped - access denied (missing permissions)`);
            if (verbose) {
              process.stdout.write('\r' + ' '.repeat(80) + '\r');
              console.log(chalk.yellow(`    Skipped (access denied): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
            }
            totalUpdated++;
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
              const errorMessages = retryErrors.map(e => e.message).join('\n');
              throw new SyncError(
                `${definition.namespace}.${definition.key}: Failed to create after retry:\n${errorMessages}`,
                {
                  definition,
                  errors: retryErrors,
                  operation: 'CREATE_METAFIELD_DEFINITION'
                }
              );
            } else {
              totalCreated++;
              totalApplied++;
              if (input.pin) {
                totalPinned++;
              }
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
              const errorMessages = retryErrors.map(e => e.message).join('\n');
              throw new SyncError(
                `${definition.namespace}.${definition.key}: Failed to create after retry:\n${errorMessages}`,
                {
                  definition,
                  errors: retryErrors,
                  operation: 'CREATE_METAFIELD_DEFINITION'
                }
              );
            } else {
              // Successfully created without validation
              totalCreated++;
              totalApplied++;
            }
          } else {
            // This is a real error that should stop the sync
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            const errorMessages = errors.map(e => e.message).join('\n');
            throw new SyncError(
              `${definition.namespace}.${definition.key}: CreateMetafieldDefinition validation errors:\n${errorMessages}`,
              {
                definition,
                errors,
                operation: 'CREATE_METAFIELD_DEFINITION'
              }
            );
          }
        } else {
          totalCreated++;
          totalApplied++;
          // Track successful pins
          if (input.pin) {
            totalPinned++;
          }
        }
        
      } catch (error) {
        // Check if it's an access denied error at the GraphQL level
        if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
          this.notices.push(`Metafield definition '${definition.namespace}.${definition.key}' (${definition.ownerType}) skipped - access denied (missing permissions)`);
          if (verbose) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.yellow(`    Skipped (access denied): ${definition.namespace}.${definition.key} (${definition.ownerType})`));
          }
          totalUpdated++;
        }
        // Check if it's a "Key is in use" error (definition already exists)
        else if (error.message.includes('Key is in use') || error.message.includes('in use for')) {
          if (verbose) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            console.log(chalk.gray(`    Skipped (already exists): ${definition.namespace}.${definition.key}`));
          }
          totalUpdated++;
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
                  const finalErrors = finalRetry.data.metafieldDefinitionCreate.userErrors;
                  process.stdout.write('\r' + ' '.repeat(80) + '\r');
                  const errorMessages = finalErrors.map(e => e.message).join('\n');
                  throw new SyncError(
                    `${definition.namespace}.${definition.key}: Failed after final retry:\n${errorMessages}`,
                    {
                      definition,
                      errors: finalErrors,
                      operation: 'CREATE_METAFIELD_DEFINITION'
                    }
                  );
                } else {
                  totalCreated++;
                  totalApplied++;
                  if (input.pin) {
                    totalPinned++;
                  }
                }
              } else {
                process.stdout.write('\r' + ' '.repeat(80) + '\r');
                const errorMessages = retryErrors.map(e => e.message).join('\n');
                throw new SyncError(
                  `${definition.namespace}.${definition.key}: Failed to create after removing validation:\n${errorMessages}`,
                  {
                    definition,
                    errors: retryErrors,
                    operation: 'CREATE_METAFIELD_DEFINITION'
                  }
                );
              }
            } else {
              totalCreated++;
              totalApplied++;
            }
          } catch (retryError) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            throw new SyncError(
              `${definition.namespace}.${definition.key}: Error on retry: ${retryError.message}`,
              {
                definition,
                originalError: retryError,
                operation: 'CREATE_METAFIELD_DEFINITION'
              }
            );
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
              const errorMessages = retryErrors.map(e => e.message).join('\n');
              throw new SyncError(
                `${definition.namespace}.${definition.key}: Failed to create after retry:\n${errorMessages}`,
                {
                  definition,
                  errors: retryErrors,
                  operation: 'CREATE_METAFIELD_DEFINITION'
                }
              );
            } else {
              // Successfully created without validation
              totalCreated++;
              totalApplied++;
              if (input.pin) {
                totalPinned++;
              }
            }
          } catch (retryError) {
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            throw new SyncError(
              `${definition.namespace}.${definition.key}: Error on retry: ${retryError.message}`,
              {
                definition,
                originalError: retryError,
                operation: 'CREATE_METAFIELD_DEFINITION'
              }
            );
          }
        } else {
          // Re-throw all other errors to stop the sync
          throw error;
        }
      }
    }
    
    // Clear progress indicator before showing results
    if (!verbose && totalCount > 0) {
      this.clearProgress(verbose);
    }
    
    const result = {
      created: totalCreated,
      updated: totalUpdated,
      errors: 0,
      pinned: totalPinned
    };
    
    if (this.notices && this.notices.length > 0) {
      result.notices = this.notices;
    }
    
    return result;
    }, { verbose });
  }
}