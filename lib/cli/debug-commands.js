import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { MetafieldDefinitionsList } from '../debug/list-metafields.js';

const GET_METAOBJECT_DEFINITION_BY_ID = `
  query GetMetaobjectDefinition($id: ID!) {
    metaobjectDefinition(id: $id) {
      id
      type
      name
      description
      access {
        admin
        storefront
      }
      fieldDefinitions {
        key
        name
        description
        required
        type {
          name
          category
        }
        validations {
          name
          value
        }
      }
    }
  }
`;

const GET_ALL_METAOBJECT_DEFINITIONS = `
  query GetAllMetaobjectDefinitions($first: Int!) {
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
`;

export function addDebugCommands(program) {
  program
    .command('lookup <gid>')
    .description('Look up a metaobject definition by GID in source and target stores')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed field information', false)
    .action(async (gid, options) => {
      if (!gid) {
        console.error(chalk.red('Error: GID parameter is required'));
        console.log(chalk.gray('Example: metasync lookup "gid://shopify/MetaobjectDefinition/1904607437"'));
        process.exit(1);
      }

      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\nLooking up GID: ${gid}`));
        console.log(chalk.bold(`Source: ${sourceShop.name} → Target: ${targetShop.name}\n`));

        const sourceClient = createShopifyClient(sourceShop);
        const targetClient = createShopifyClient(targetShop);
        const database = new SyncDatabase(sourceShop.name, targetShop.name);

        // Look up in source store
        console.log(chalk.cyan('🔍 Searching source store...'));
        let sourceDefinition = null;
        try {
          const sourceResponse = await sourceClient.request(GET_METAOBJECT_DEFINITION_BY_ID, {
            variables: { id: gid }
          });
          sourceDefinition = sourceResponse.data.metaobjectDefinition;
          
          if (sourceDefinition) {
            console.log(chalk.green(`  ✓ Found in source: ${sourceDefinition.name} (${sourceDefinition.type})`));
            
            if (options.verbose) {
              console.log(chalk.gray(`    Description: ${sourceDefinition.description || 'None'}`));
              console.log(chalk.gray(`    Access: Admin=${sourceDefinition.access?.admin || 'Unknown'}, Storefront=${sourceDefinition.access?.storefront || 'Unknown'}`));
              
              if (sourceDefinition.fieldDefinitions && sourceDefinition.fieldDefinitions.length > 0) {
                console.log(chalk.gray(`    Fields (${sourceDefinition.fieldDefinitions.length}):`));
                sourceDefinition.fieldDefinitions.forEach((field, index) => {
                  console.log(chalk.gray(`      ${index}: ${field.key} (${field.type?.name || 'unknown'}) - ${field.required ? 'Required' : 'Optional'}`));
                  if (field.validations && field.validations.length > 0) {
                    field.validations.forEach(validation => {
                      console.log(chalk.gray(`        Validation: ${validation.name} = ${validation.value}`));
                    });
                  }
                });
              }
            }
          } else {
            console.log(chalk.yellow('  ⚠ Not found in source store'));
          }
        } catch (error) {
          console.log(chalk.red(`  ✗ Error querying source: ${error.message}`));
        }

        // Check if it's in the database
        if (sourceDefinition) {
          console.log(chalk.cyan('\n💾 Checking database...'));
          
          const sourceDefinitions = database.getSourceMetaobjectDefinitions();
          const foundInDb = sourceDefinitions.find(def => def.id === gid);
          
          if (foundInDb) {
            console.log(chalk.green(`  ✓ Found in database: ${foundInDb.name} (${foundInDb.type})`));
            if (options.verbose) {
              console.log(chalk.gray(`    Database GID: ${foundInDb.id}`));
              console.log(chalk.gray(`    Description: ${foundInDb.description || 'None'}`));
              if (foundInDb.fieldDefinitions && foundInDb.fieldDefinitions.length > 0) {
                console.log(chalk.gray(`    Fields (${foundInDb.fieldDefinitions.length}):`));
                foundInDb.fieldDefinitions.forEach((field, index) => {
                  console.log(chalk.gray(`      ${index}: ${field.key} (${field.type?.name || 'unknown'})`));
                });
              }
            }
          } else {
            console.log(chalk.red(`  ✗ NOT found in database`));
            console.log(chalk.yellow(`    This suggests the definition wasn't ingested properly`));
            
            // Show what definitions ARE in the database for comparison
            const dbDefinitionTypes = sourceDefinitions.map(def => def.type);
            if (dbDefinitionTypes.length > 0) {
              console.log(chalk.gray(`    Database contains ${dbDefinitionTypes.length} definitions: ${dbDefinitionTypes.join(', ')}`));
            } else {
              console.log(chalk.gray(`    Database contains no metaobject definitions`));
            }
          }
          
          console.log(chalk.cyan('\n🗂 Checking target mapping...'));
          
          // Get all target definitions to build mapping
          try {
            const targetResponse = await targetClient.request(GET_ALL_METAOBJECT_DEFINITIONS, {
              variables: { first: 250 }
            });
            
            // Find matching definition by type
            const matchingTargetDef = targetResponse.data.metaobjectDefinitions.edges
              .find(edge => edge.node.type === sourceDefinition.type);
            
            if (matchingTargetDef) {
              const targetGid = matchingTargetDef.node.id;
              console.log(chalk.green(`  ✓ Found mapping: ${gid} → ${targetGid}`));
              
              // Get full details of target definition
              try {
                const targetDetailResponse = await targetClient.request(GET_METAOBJECT_DEFINITION_BY_ID, {
                  variables: { id: targetGid }
                });
                const targetDefinition = targetDetailResponse.data.metaobjectDefinition;
                
                if (targetDefinition) {
                  console.log(chalk.green(`  ✓ Target definition: ${targetDefinition.name} (${targetDefinition.type})`));
                  
                  if (options.verbose) {
                    console.log(chalk.gray(`    Target GID: ${targetDefinition.id}`));
                    console.log(chalk.gray(`    Description: ${targetDefinition.description || 'None'}`));
                    console.log(chalk.gray(`    Access: Admin=${targetDefinition.access?.admin || 'Unknown'}, Storefront=${targetDefinition.access?.storefront || 'Unknown'}`));
                    
                    if (targetDefinition.fieldDefinitions && targetDefinition.fieldDefinitions.length > 0) {
                      console.log(chalk.gray(`    Target Fields (${targetDefinition.fieldDefinitions.length}):`));
                      targetDefinition.fieldDefinitions.forEach((field, index) => {
                        console.log(chalk.gray(`      ${index}: ${field.key} (${field.type?.name || 'unknown'}) - ${field.required ? 'Required' : 'Optional'}`));
                        if (field.validations && field.validations.length > 0) {
                          field.validations.forEach(validation => {
                            console.log(chalk.gray(`        Validation: ${validation.name} = ${validation.value}`));
                          });
                        }
                      });
                    }
                  }
                }
              } catch (error) {
                console.log(chalk.red(`  ✗ Error getting target definition details: ${error.message}`));
              }
            } else {
              console.log(chalk.yellow(`  ⚠ No matching definition found in target (type: ${sourceDefinition.type})`));
              console.log(chalk.gray('    This definition may need to be created in the target store'));
            }
          } catch (error) {
            console.log(chalk.red(`  ✗ Error querying target: ${error.message}`));
          }
        }

        // Summary
        console.log(chalk.bold('\n📋 Summary:'));
        if (sourceDefinition) {
          console.log(chalk.green(`  Source: Found ${sourceDefinition.type} definition`));
        } else {
          console.log(chalk.red('  Source: Definition not found'));
        }

        database.close();

      } catch (error) {
        console.error(chalk.red('Lookup failed:'), error.message);
        process.exit(1);
      }
    });

  program
    .command('list-definitions')
    .description('List all metaobject definitions in source and/or target store')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('--source-only', 'Only list source definitions')
    .option('--target-only', 'Only list target definitions')
    .option('-v, --verbose', 'Show GIDs and descriptions', false)
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\nListing metaobject definitions`));
        console.log(chalk.bold(`Source: ${sourceShop.name} → Target: ${targetShop.name}\n`));

        if (!options.targetOnly) {
          console.log(chalk.cyan('📦 Source store definitions:'));
          const sourceClient = createShopifyClient(sourceShop);
          
          try {
            const sourceResponse = await sourceClient.request(GET_ALL_METAOBJECT_DEFINITIONS, {
              variables: { first: 250 }
            });
            
            const sourceDefinitions = sourceResponse.data.metaobjectDefinitions.edges;
            if (sourceDefinitions.length > 0) {
              sourceDefinitions.forEach((edge, index) => {
                const def = edge.node;
                console.log(chalk.green(`  ${index + 1}. ${def.name} (${def.type})`));
                if (options.verbose) {
                  console.log(chalk.gray(`     GID: ${def.id}`));
                }
              });
            } else {
              console.log(chalk.gray('  No definitions found'));
            }
          } catch (error) {
            console.log(chalk.red(`  Error: ${error.message}`));
          }
        }

        if (!options.sourceOnly) {
          console.log(chalk.cyan('\n🎯 Target store definitions:'));
          const targetClient = createShopifyClient(targetShop);
          
          try {
            const targetResponse = await targetClient.request(GET_ALL_METAOBJECT_DEFINITIONS, {
              variables: { first: 250 }
            });
            
            const targetDefinitions = targetResponse.data.metaobjectDefinitions.edges;
            if (targetDefinitions.length > 0) {
              targetDefinitions.forEach((edge, index) => {
                const def = edge.node;
                console.log(chalk.blue(`  ${index + 1}. ${def.name} (${def.type})`));
                if (options.verbose) {
                  console.log(chalk.gray(`     GID: ${def.id}`));
                }
              });
            } else {
              console.log(chalk.gray('  No definitions found'));
            }
          } catch (error) {
            console.log(chalk.red(`  Error: ${error.message}`));
          }
        }

      } catch (error) {
        console.error(chalk.red('List failed:'), error.message);
        process.exit(1);
      }
    });

  program
    .command('list-metafields')
    .description('List all metafield definitions in target store')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-o, --owner <type>', 'Filter by owner type (e.g., PRODUCT, COLLECTION)')
    .option('-n, --namespace <namespace>', 'Filter by namespace')
    .option('-k, --key <key>', 'Search for specific key')
    .action(async (options) => {
      try {
        const { targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\nListing metafield definitions in target store`));
        console.log(chalk.bold(`Target: ${targetShop.name}\n`));

        const targetClient = createShopifyClient(targetShop);
        const lister = new MetafieldDefinitionsList(targetClient);
        
        if (options.namespace && options.key && options.owner) {
          // Search for specific metafield
          await lister.findMetafieldDefinition(options.namespace, options.key, options.owner);
        } else {
          // List all metafields
          const definitions = await lister.listAllMetafieldDefinitions();
          
          // Apply filters if provided
          if (options.owner || options.namespace) {
            console.log(chalk.yellow('\nFiltered results:'));
            const filtered = definitions.filter(def => {
              if (options.owner && def.ownerType !== options.owner) return false;
              if (options.namespace && def.namespace !== options.namespace) return false;
              return true;
            });
            
            if (filtered.length > 0) {
              console.log(chalk.green(`Found ${filtered.length} matching definitions:`));
              for (const def of filtered) {
                console.log(chalk.cyan(`  ${def.namespace}.${def.key} (${def.ownerType})`));
              }
            } else {
              console.log(chalk.gray('No matching definitions found'));
            }
          }
        }

      } catch (error) {
        console.error(chalk.red('List metafields failed:'), error.message);
        process.exit(1);
      }
    });
}