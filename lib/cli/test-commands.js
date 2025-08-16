import chalk from 'chalk';
import { execSync } from 'child_process';
import { existsSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { createShopifyClient } from '../shopify.js';
import { SyncDatabase } from '../database.js';
import { getShops } from './utils.js';
import { ReferenceResolver } from '../utils/reference-resolver.js';
import inquirer from 'inquirer';

const PRODUCT_DELETE = `
  mutation DeleteProduct($id: ID!) {
    productDelete(input: { id: $id }) {
      deletedProductId
      userErrors {
        field
        message
      }
    }
  }
`;

const METAOBJECT_DELETE = `
  mutation DeleteMetaobject($id: ID!) {
    metaobjectDelete(id: $id) {
      deletedId
      userErrors {
        field
        message
      }
    }
  }
`;

const COLLECTION_DELETE = `
  mutation DeleteCollection($id: ID!) {
    collectionDelete(input: { id: $id }) {
      deletedCollectionId
      userErrors {
        field
        message
      }
    }
  }
`;

const FILE_DELETE = `
  mutation DeleteFiles($fileIds: [ID!]!) {
    fileDelete(fileIds: $fileIds) {
      deletedFileIds
      userErrors {
        field
        message
      }
    }
  }
`;

export function registerTestCommands(program) {
  const testCmd = program
    .command('test')
    .description('Testing and cleanup utilities')
    .configureHelp({
      subcommandTerm: (cmd) => cmd.name() + ' ' + cmd.usage()
    })
    .action(() => {
      // When 'test' is called without subcommand, show help
      testCmd.outputHelp();
    });

  // End-to-end test
  testCmd
    .command('endtoend')
    .description('Run end-to-end test with demo stores')
    .option('-s, --source <shop>', 'Source shop (default: demo-source)')
    .option('-t, --target <shop>', 'Target shop (default: demo-target)')
    .option('-v, --verbose', 'Show detailed output')
    .action(async (options) => {
      await runEndToEndTest(options);
    });

  // Reset command - cleans target store and database
  testCmd
    .command('reset')
    .description('Reset target store and database for fresh testing')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-f, --force', 'Skip confirmation', false)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--keep-definitions', 'Keep metafield and metaobject definitions', false)
    .action(async (options) => {
      await resetForTesting(options);
    });

  // Cleanup command - just cleans target store
  testCmd
    .command('cleanup')
    .description('Delete all test data from target store')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-f, --force', 'Skip confirmation', false)
    .option('-v, --verbose', 'Show detailed output', false)
    .option('--products', 'Delete only products', false)
    .option('--metaobjects', 'Delete only metaobjects', false)
    .option('--collections', 'Delete only collections', false)
    .option('--files', 'Delete only files', false)
    .option('--keep-definitions', 'Keep metafield and metaobject definitions', false)
    .action(async (options) => {
      await cleanupTargetStore(options);
    });
}

async function resetForTesting(options) {
  const { sourceShop, targetShop } = await getShops(options);
  
  console.log(chalk.bold('\n🔄 Reset for Testing'));
  console.log(chalk.gray(`Source: ${sourceShop.name} → Target: ${targetShop.name}\n`));

  if (!options.force) {
    const { confirm } = await inquirer.prompt([{
      type: 'confirm',
      name: 'confirm',
      message: `This will DELETE ALL DATA from ${targetShop.name} and reset the database. Continue?`,
      default: false
    }]);
    
    if (!confirm) {
      console.log(chalk.yellow('Reset cancelled'));
      return;
    }
  }

  // Step 1: Clean target store
  console.log(chalk.cyan('\nStep 1: Cleaning target store...'));
  await cleanupTargetStore({
    ...options,
    targetShop,
    force: true
  });

  // Step 2: Reset database
  console.log(chalk.cyan('\nStep 2: Resetting database...'));
  const dbPath = join(homedir(), '.metasync', `${sourceShop.name}__to__${targetShop.name}.db`);
  const dbWalPath = dbPath + '-wal';
  const dbShmPath = dbPath + '-shm';
  
  if (existsSync(dbPath)) {
    unlinkSync(dbPath);
    console.log(chalk.gray(`  Deleted: ${dbPath}`));
  }
  
  if (existsSync(dbWalPath)) {
    unlinkSync(dbWalPath);
  }
  
  if (existsSync(dbShmPath)) {
    unlinkSync(dbShmPath);
  }
  
  console.log(chalk.green('  ✓ Database reset complete'));
  console.log(chalk.green('\n✓ Reset complete - ready for fresh testing'));
}

async function cleanupTargetStore(options) {
  const targetShop = options.targetShop || 
    (options.target ? { name: options.target, url: options.target } : 
    (await getShops(options)).targetShop);
    
  const client = createShopifyClient(targetShop);
  
  // Determine what to delete
  const deleteAll = !options.products && !options.metaobjects && !options.collections && !options.files;
  const toDelete = {
    products: deleteAll || options.products,
    metaobjects: deleteAll || options.metaobjects,
    collections: deleteAll || options.collections,
    files: deleteAll || options.files
  };

  console.log(chalk.bold(`\n🧹 Cleaning target store: ${targetShop.name}`));
  console.log(chalk.gray('  Will delete:'));
  if (toDelete.products) console.log(chalk.gray('    • Products'));
  if (toDelete.metaobjects) console.log(chalk.gray('    • Metaobjects'));
  if (toDelete.collections) console.log(chalk.gray('    • Collections'));
  if (toDelete.files) console.log(chalk.gray('    • Files'));
  if (options.keepDefinitions) {
    console.log(chalk.yellow('  Keeping: Metafield and metaobject definitions'));
  }

  if (!options.force) {
    const { confirm } = await inquirer.prompt([{
      type: 'confirm',
      name: 'confirm',
      message: `Delete ALL selected data from ${targetShop.name}?`,
      default: false
    }]);
    
    if (!confirm) {
      console.log(chalk.yellow('Cleanup cancelled'));
      return;
    }
  }

  let totalDeleted = 0;

  // Delete products
  if (toDelete.products) {
    process.stdout.write(chalk.cyan('  Deleting products... '));
    try {
      // Get all products
      const productsQuery = `
        query GetProducts {
          products(first: 250) {
            edges {
              node {
                id
                title
              }
            }
          }
        }
      `;
      
      const productsResult = await client.request(productsQuery, {});
      const products = productsResult.data.products.edges.map(e => e.node);
      
      if (products.length === 0) {
        console.log(chalk.green(`done (0 products)`));
      } else {
        // Delete in batches of 10 using aliased mutations
        const batchSize = 10;
        let productCount = 0;
        
        for (let i = 0; i < products.length; i += batchSize) {
          const batch = products.slice(i, Math.min(i + batchSize, products.length));
          
          // Build batch mutation with aliases
          const mutations = batch.map((product, index) => `
            product${index}: productDelete(input: { id: "${product.id}" }) {
              deletedProductId
              userErrors {
                field
                message
              }
            }
          `).join('\n');
          
          const batchMutation = `
            mutation DeleteProductsBatch {
              ${mutations}
            }
          `;
          
          try {
            const result = await client.request(batchMutation, {});
            
            // Count successful deletions
            for (let j = 0; j < batch.length; j++) {
              const deleteResult = result.data[`product${j}`];
              if (deleteResult.deletedProductId) {
                productCount++;
                if (options.verbose) {
                  console.log(chalk.gray(`      Deleted: ${batch[j].title}`));
                }
              } else if (deleteResult.userErrors.length > 0 && options.verbose) {
                console.log(chalk.yellow(`      Could not delete ${batch[j].title}: ${deleteResult.userErrors[0].message}`));
              }
            }
          } catch (error) {
            if (options.verbose) {
              console.log(chalk.yellow(`      Batch delete failed: ${error.message}`));
            }
          }
        }
        
        totalDeleted += productCount;
        console.log(chalk.green(`    ✓ Deleted ${productCount} products`));
      }
    } catch (error) {
      console.log(chalk.yellow(`    ⚠ Could not delete products: ${error.message}`));
    }
  }

  // Delete metaobjects
  if (toDelete.metaobjects) {
    console.log(chalk.cyan('\n  Deleting metaobjects...'));
    try {
      // Get all metaobjects
      const metaobjectsQuery = `
        query GetMetaobjects($type: String!) {
          metaobjects(type: $type, first: 250) {
            edges {
              node {
                id
                handle
              }
            }
          }
        }
      `;
      
      // First get all metaobject types
      const typesQuery = `
        query GetMetaobjectDefinitions {
          metaobjectDefinitions(first: 250) {
            edges {
              node {
                type
              }
            }
          }
        }
      `;
      
      const typesResult = await client.request(typesQuery, {});
      const types = typesResult.data.metaobjectDefinitions.edges.map(e => e.node.type);
      
      let metaobjectCount = 0;
      for (const type of types) {
        try {
          const metaobjectsResult = await client.request(metaobjectsQuery, {
            variables: { type }
          });
          const metaobjects = metaobjectsResult.data.metaobjects.edges.map(e => e.node);
          
          if (metaobjects.length > 0) {
            // Delete in batches of 10 using aliased mutations
            const batchSize = 10;
            
            for (let i = 0; i < metaobjects.length; i += batchSize) {
              const batch = metaobjects.slice(i, Math.min(i + batchSize, metaobjects.length));
              
              // Build batch mutation with aliases
              const mutations = batch.map((metaobject, index) => `
                metaobject${index}: metaobjectDelete(id: "${metaobject.id}") {
                  deletedId
                  userErrors {
                    field
                    message
                  }
                }
              `).join('\n');
              
              const batchMutation = `
                mutation DeleteMetaobjectsBatch {
                  ${mutations}
                }
              `;
              
              try {
                const result = await client.request(batchMutation, {});
                
                // Count successful deletions
                for (let j = 0; j < batch.length; j++) {
                  const deleteResult = result.data[`metaobject${j}`];
                  if (deleteResult.deletedId) {
                    metaobjectCount++;
                    if (options.verbose) {
                      console.log(chalk.gray(`      Deleted ${type}: ${batch[j].handle || batch[j].id}`));
                    }
                  } else if (deleteResult.userErrors.length > 0 && options.verbose) {
                    console.log(chalk.yellow(`      Could not delete ${batch[j].handle}: ${deleteResult.userErrors[0].message}`));
                  }
                }
              } catch (error) {
                if (options.verbose) {
                  console.log(chalk.yellow(`      Batch delete failed for ${type}: ${error.message}`));
                }
              }
            }
          }
        } catch (error) {
          if (options.verbose) {
            console.log(chalk.yellow(`      Could not query ${type}: ${error.message}`));
          }
        }
      }
      
      totalDeleted += metaobjectCount;
      console.log(chalk.green(`    ✓ Deleted ${metaobjectCount} metaobjects`));
    } catch (error) {
      console.log(chalk.yellow(`    ⚠ Could not delete metaobjects: ${error.message}`));
    }
  }

  // Delete collections
  if (toDelete.collections) {
    console.log(chalk.cyan('\n  Deleting collections...'));
    try {
      // Get all collections
      const collectionsQuery = `
        query GetCollections {
          collections(first: 250) {
            edges {
              node {
                id
                title
              }
            }
          }
        }
      `;
      
      const collectionsResult = await client.request(collectionsQuery, {});
      const collections = collectionsResult.data.collections.edges.map(e => e.node);
      
      if (collections.length === 0) {
        console.log(chalk.green(`    ✓ Deleted 0 collections`));
      } else {
        // Delete in batches of 10 using aliased mutations
        const batchSize = 10;
        let collectionCount = 0;
        
        for (let i = 0; i < collections.length; i += batchSize) {
          const batch = collections.slice(i, Math.min(i + batchSize, collections.length));
          
          // Build batch mutation with aliases
          const mutations = batch.map((collection, index) => `
            collection${index}: collectionDelete(input: { id: "${collection.id}" }) {
              deletedCollectionId
              userErrors {
                field
                message
              }
            }
          `).join('\n');
          
          const batchMutation = `
            mutation DeleteCollectionsBatch {
              ${mutations}
            }
          `;
          
          try {
            const result = await client.request(batchMutation, {});
            
            // Count successful deletions
            for (let j = 0; j < batch.length; j++) {
              const deleteResult = result.data[`collection${j}`];
              if (deleteResult.deletedCollectionId) {
                collectionCount++;
                if (options.verbose) {
                  console.log(chalk.gray(`      Deleted: ${batch[j].title}`));
                }
              } else if (deleteResult.userErrors.length > 0 && options.verbose) {
                console.log(chalk.yellow(`      Could not delete ${batch[j].title}: ${deleteResult.userErrors[0].message}`));
              }
            }
          } catch (error) {
            if (options.verbose) {
              console.log(chalk.yellow(`      Batch delete failed: ${error.message}`));
            }
          }
        }
        
        totalDeleted += collectionCount;
        console.log(chalk.green(`    ✓ Deleted ${collectionCount} collections`));
      }
    } catch (error) {
      console.log(chalk.yellow(`    ⚠ Could not delete collections: ${error.message}`));
    }
  }

  // Delete files
  if (toDelete.files) {
    console.log(chalk.cyan('\n  Deleting files...'));
    try {
      // Get all files
      const filesQuery = `
        query GetFiles {
          files(first: 250) {
            edges {
              node {
                id
                alt
              }
            }
          }
        }
      `;
      
      const filesResult = await client.request(filesQuery, {});
      const files = filesResult.data.files.edges.map(e => e.node);
      
      if (files.length > 0) {
        // Delete in batches of 10
        let fileCount = 0;
        for (let i = 0; i < files.length; i += 10) {
          const batch = files.slice(i, i + 10).map(f => f.id);
          try {
            await client.request(FILE_DELETE, {
              variables: { fileIds: batch }
            });
            fileCount += batch.length;
          } catch (error) {
            if (options.verbose) {
              console.log(chalk.yellow(`      Could not delete batch: ${error.message}`));
            }
          }
        }
        
        totalDeleted += fileCount;
        console.log(chalk.green(`    ✓ Deleted ${fileCount} files`));
      } else {
        console.log(chalk.gray('    No files to delete'));
      }
    } catch (error) {
      console.log(chalk.yellow(`    ⚠ Could not delete files: ${error.message}`));
    }
  }

  console.log(chalk.green(`\n✓ Cleanup complete - deleted ${totalDeleted} items`));
}

async function runEndToEndTest(options) {
  const sourceShop = options.source || 'demo-source';
  const targetShop = options.target || 'demo-target';
  
  console.log(chalk.bold('🧪 Running End-to-End Test'));
  console.log(chalk.gray(`  Source: ${sourceShop}`));
  console.log(chalk.gray(`  Target: ${targetShop}\n`));

  const testResults = {
    cleanup: false,
    reset: false,
    sync: false,
    verification: false
  };

  try {
    // Step 1: Cleanup target store
    console.log(chalk.cyan('Step 1: Cleanup'));
    console.log(chalk.gray('  Cleaning up target store...'));
    await cleanupTargetStore({
      target: targetShop,
      force: true,
      verbose: options.verbose
    });
    testResults.cleanup = true;
    console.log(chalk.green('  ✓ Cleanup completed successfully\n'));

    // Step 2: Reset database
    console.log(chalk.cyan('Step 2: Reset Database'));
    console.log(chalk.gray('  Deleting and recreating SQLite database...'));
    
    const dbPath = join(homedir(), '.metasync', `${sourceShop}__to__${targetShop}.db`);
    const dbWalPath = dbPath + '-wal';
    const dbShmPath = dbPath + '-shm';
    
    if (existsSync(dbPath)) {
      unlinkSync(dbPath);
      console.log(chalk.gray(`  Deleted: ${dbPath}`));
    }
    if (existsSync(dbWalPath)) unlinkSync(dbWalPath);
    if (existsSync(dbShmPath)) unlinkSync(dbShmPath);
    
    testResults.reset = true;
    console.log(chalk.green('  ✓ Database reset completed\n'));

    // Step 3: Run sync
    console.log(chalk.cyan('Step 3: Sync Data'));
    console.log(chalk.gray('  Running sync from demo-source to demo-target...'));
    
    try {
      const cmd = `metasync sync --source ${sourceShop} --target ${targetShop} --fresh`;
      execSync(cmd, { stdio: options.verbose ? 'inherit' : 'pipe' });
      testResults.sync = true;
      console.log(chalk.green('  ✓ Sync completed successfully\n'));
    } catch (error) {
      throw new Error(`Sync failed: ${error.message}`);
    }

    // Step 4: Verify data
    console.log(chalk.cyan('Step 4: Verify Data'));
    console.log(chalk.gray('  Checking synced data in target store...'));
    
    const sourceClient = createShopifyClient({ name: sourceShop });
    const targetClient = createShopifyClient({ name: targetShop });
    const db = new SyncDatabase(sourceShop, targetShop);
    const resolver = new ReferenceResolver(db, targetClient);
    
    // Check for specific test product
    console.log(chalk.gray('  Checking for product: "The Collection Snowboard: Liquid"...'));
    
    const productQuery = `
      query GetProduct {
        productByHandle(handle: "the-collection-snowboard-liquid") {
          id
          title
          handle
          metafields(first: 10) {
            edges {
              node {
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
    
    const productResult = await targetClient.request(productQuery, {});
    const product = productResult.data.productByHandle;
    
    if (product) {
      console.log(chalk.green(`    ✓ Product found: ${product.title} (${product.handle})`));
      
      // Check metafields
      if (product.metafields && product.metafields.edges.length > 0) {
        console.log(chalk.gray(`    Found ${product.metafields.edges.length} product metafields`));
        
        // Look for variant reference
        const variantRef = product.metafields.edges.find(
          e => e.node.key === 'main_variant' && e.node.type === 'variant_reference'
        );
        
        if (variantRef) {
          const mainVariantGid = variantRef.node.value;
          console.log(chalk.gray(`    Found custom.main_variant: ${mainVariantGid}`));
          
          // Verify the referenced variant exists
          console.log(chalk.gray(`    Verifying referenced variant in TARGET store...`));
          console.log(chalk.gray(`    Target variant GID: ${mainVariantGid}`));
          
          const targetVariant = await resolver.getTargetResource(mainVariantGid, 'productVariant');
          
          if (targetVariant) {
            console.log(chalk.green(`    ✓ Referenced variant found in target: ${targetVariant.title}`));
            
            // Validate the variant title
            if (targetVariant.title !== 'Default Title') {
              throw new Error(`Expected variant title to be "Default Title" but got "${targetVariant.title}"`);
            }
            console.log(chalk.green(`    ✓ Variant title validated: "Default Title"`));
            
            // Verify it belongs to the correct product
            if (targetVariant.product) {
              console.log(chalk.green(`    ✓ Variant belongs to product: ${targetVariant.product.title}`));
            }
          } else {
            throw new Error(`Referenced variant ${mainVariantGid} not found in target store`);
          }
        }
      }
    } else {
      throw new Error('Test product not found in target store');
    }
    
    // Check collections
    console.log(chalk.gray('  Checking collections...'));
    
    const collectionsQuery = `
      query GetCollections {
        collections(first: 10) {
          edges {
            node {
              id
              title
              handle
            }
          }
        }
      }
    `;
    
    const collectionsResult = await targetClient.request(collectionsQuery, {});
    const collections = collectionsResult.data.collections.edges;
    
    if (collections.length > 0) {
      console.log(chalk.green(`    ✓ Found ${collections.length} collections`));
    } else {
      throw new Error('No collections found in target store');
    }
    
    testResults.verification = true;
    console.log(chalk.green('  ✓ Data verification completed\n'));
    
    db.close();

  } catch (error) {
    console.error(chalk.red(`\n${error.message}`));
    if (error.stack && options.verbose) {
      console.error(chalk.gray(error.stack));
    }
  }

  // Summary
  console.log(chalk.bold('\n📊 Test Results Summary\n'));
  
  console.log(testResults.cleanup ? chalk.green('  ✓ Cleanup') : chalk.red('  ✗ Cleanup'));
  console.log(testResults.reset ? chalk.green('  ✓ Database Reset') : chalk.red('  ✗ Database Reset'));
  console.log(testResults.sync ? chalk.green('  ✓ Sync') : chalk.red('  ✗ Sync'));
  console.log(testResults.verification ? chalk.green('  ✓ Data Verification') : chalk.red('  ✗ Data Verification'));
  
  const allPassed = Object.values(testResults).every(r => r);
  
  if (allPassed) {
    console.log(chalk.green('\n✅ All tests passed!'));
  } else {
    console.log(chalk.red('\n❌ Some tests failed'));
    process.exit(1);
  }
}