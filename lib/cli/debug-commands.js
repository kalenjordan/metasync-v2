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
    .command('lookup-metaobject <gid>')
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
    .command('lookup <handle>')
    .description('Look up a product by handle in source, database, and target')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('--source-only', 'Only show source store data')
    .option('--db-only', 'Only show database data')
    .option('--target-only', 'Only show target store data')
    .action(async (handleOrGid, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\n🔍 Looking up product: ${handleOrGid}\n`));
        
        // Initialize database
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        // Determine if input is a GID or handle
        const isGid = handleOrGid.startsWith('gid://');
        
        const PRODUCT_BY_HANDLE_QUERY = `
          query GetProductByHandle($handle: String!) {
            productByHandle(handle: $handle) {
              id
              handle
              title
              descriptionHtml
              vendor
              productType
              tags
              status
              updatedAt
              options {
                name
                position
                values
              }
              variants(first: 10) {
                edges {
                  node {
                    id
                    title
                    sku
                    barcode
                    price
                    compareAtPrice
                    selectedOptions {
                      name
                      value
                    }
                  }
                }
              }
              metafields(first: 100) {
                edges {
                  node {
                    id
                    namespace
                    key
                    value
                    type
                  }
                }
              }
            }
          }
        `;
        
        const PRODUCT_BY_ID_QUERY = `
          query GetProductById($id: ID!) {
            product(id: $id) {
              id
              handle
              title
              descriptionHtml
              vendor
              productType
              tags
              status
              updatedAt
              options {
                name
                position
                values
              }
              variants(first: 10) {
                edges {
                  node {
                    id
                    sku
                    title
                    selectedOptions {
                      name
                      value
                    }
                  }
                }
              }
              metafields(first: 20) {
                edges {
                  node {
                    id
                    namespace
                    key
                    value
                    type
                  }
                }
              }
            }
          }
        `;
        
        // Choose the appropriate query based on input type
        const PRODUCT_QUERY = isGid ? PRODUCT_BY_ID_QUERY : PRODUCT_BY_HANDLE_QUERY;
        
        // 1. SOURCE STORE DATA
        if (!options.dbOnly && !options.targetOnly) {
          console.log(chalk.cyan('═══ SOURCE STORE (' + sourceShop.name + ') ═══'));
          
          try {
            const sourceClient = createShopifyClient(sourceShop);
            const variables = isGid ? { id: handleOrGid } : { handle: handleOrGid };
            const sourceResponse = await sourceClient.request(PRODUCT_QUERY, {
              variables
            });
            
            const sourceProduct = isGid ? sourceResponse.data.product : sourceResponse.data.productByHandle;
            
            if (sourceProduct) {
              console.log(chalk.green('✓ Product found in source'));
              console.log(chalk.gray('  ID: ' + sourceProduct.id));
              console.log(chalk.gray('  Title: ' + sourceProduct.title));
              console.log(chalk.gray('  Vendor: ' + (sourceProduct.vendor || 'N/A')));
              console.log(chalk.gray('  Type: ' + (sourceProduct.productType || 'N/A')));
              console.log(chalk.gray('  Status: ' + sourceProduct.status));
              console.log(chalk.gray('  Updated: ' + sourceProduct.updatedAt));
              
              // Metafields
              if (sourceProduct.metafields?.edges?.length > 0) {
                console.log(chalk.green(`  Metafields (${sourceProduct.metafields.edges.length}):`));
                sourceProduct.metafields.edges.forEach(edge => {
                  const mf = edge.node;
                  const value = mf.value.length > 50 ? mf.value.substring(0, 50) + '...' : mf.value;
                  console.log(chalk.gray(`    - ${mf.namespace}.${mf.key}: ${value} (${mf.type})`));
                });
              } else {
                console.log(chalk.yellow('  No metafields found'));
              }
              
              // Variants
              if (sourceProduct.variants?.edges?.length > 0) {
                console.log(chalk.cyan(`  Variants: ${sourceProduct.variants.edges.length}`));
              }
            } else {
              console.log(chalk.red('✗ Product not found in source store'));
            }
          } catch (error) {
            console.log(chalk.red('✗ Error fetching from source: ' + error.message));
          }
          
          console.log();
        }
        
        // 2. DATABASE DATA
        if (!options.sourceOnly && !options.targetOnly) {
          console.log(chalk.cyan('═══ DATABASE ═══'));
          
          try {
            // Query by GID or handle depending on input
            const dbProduct = isGid 
              ? database.db.prepare(`
                  SELECT * FROM source_products WHERE source_gid = ?
                `).get(handleOrGid)
              : database.db.prepare(`
                  SELECT * FROM source_products WHERE handle = ?
                `).get(handleOrGid);
            
            if (dbProduct) {
              console.log(chalk.green('✓ Product found in database'));
              console.log(chalk.gray('  Source GID: ' + dbProduct.source_gid));
              console.log(chalk.gray('  Handle: ' + dbProduct.handle));
              console.log(chalk.gray('  Updated at: ' + dbProduct.updated_at));
              
              const productData = JSON.parse(dbProduct.json);
              console.log(chalk.gray('  Title: ' + productData.title));
              
              // Check metafields in JSON
              if (productData.metafields && productData.metafields.length > 0) {
                console.log(chalk.green(`  Metafields in JSON (${productData.metafields.length}):`));
                productData.metafields.forEach(mf => {
                  const value = mf.value.length > 50 ? mf.value.substring(0, 50) + '...' : mf.value;
                  console.log(chalk.gray(`    - ${mf.namespace}.${mf.key}: ${value} (${mf.type})`));
                });
              } else {
                console.log(chalk.yellow('  No metafields in stored JSON'));
              }
              
              // Check ID mapping - use the handle from dbProduct, not the input
              const idMap = database.getIdMapByHandle('product', dbProduct.handle);
              if (idMap) {
                console.log(chalk.cyan('  ID Mapping:'));
                console.log(chalk.gray(`    Target GID: ${idMap.target_gid || 'Not set'}`));
              }
            } else {
              console.log(chalk.red('✗ Product not found in database'));
            }
          } catch (error) {
            console.log(chalk.red('✗ Error reading from database: ' + error.message));
          }
          
          console.log();
        }
        
        // 3. TARGET STORE DATA
        if (!options.sourceOnly && !options.dbOnly) {
          console.log(chalk.cyan('═══ TARGET STORE (' + targetShop.name + ') ═══'));
          
          try {
            const targetClient = createShopifyClient(targetShop);
            
            // If we have a source GID, check for ID mapping to get target GID
            let targetLookupValue = handleOrGid;
            let useTargetGid = isGid;
            
            if (isGid) {
              const idMap = database.getIdMap('product', handleOrGid);
              if (idMap?.target_gid) {
                targetLookupValue = idMap.target_gid;
                console.log(chalk.gray(`  Using mapped target GID: ${targetLookupValue}`));
              } else {
                console.log(chalk.yellow(`  No ID mapping found, using source GID`));
              }
            }
            
            const variables = useTargetGid ? { id: targetLookupValue } : { handle: targetLookupValue };
            const targetResponse = await targetClient.request(PRODUCT_QUERY, {
              variables
            });
            
            const targetProduct = useTargetGid ? targetResponse.data.product : targetResponse.data.productByHandle;
            
            if (targetProduct) {
              console.log(chalk.green('✓ Product found in target'));
              console.log(chalk.gray('  ID: ' + targetProduct.id));
              console.log(chalk.gray('  Title: ' + targetProduct.title));
              
              // Metafields
              if (targetProduct.metafields?.edges?.length > 0) {
                console.log(chalk.green(`  Metafields (${targetProduct.metafields.edges.length}):`));
                targetProduct.metafields.edges.forEach(edge => {
                  const mf = edge.node;
                  const value = mf.value.length > 50 ? mf.value.substring(0, 50) + '...' : mf.value;
                  console.log(chalk.gray(`    - ${mf.namespace}.${mf.key}: ${value} (${mf.type})`));
                });
              } else {
                console.log(chalk.yellow('  No metafields found'));
              }
            } else {
              console.log(chalk.red('✗ Product not found in target store'));
            }
          } catch (error) {
            console.log(chalk.red('✗ Error fetching from target: ' + error.message));
          }
        }
        
        database.close();
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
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