import chalk from 'chalk';
import { execSync } from 'child_process';
import { existsSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { createShopifyClient } from '../shopify.js';
import { SyncDatabase } from '../database.js';
import { getShops, formatShopPair } from './utils.js';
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

const PAGE_DELETE = `
  mutation DeletePage($id: ID!) {
    pageDelete(id: $id) {
      deletedPageId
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
    .option('--pages', 'Delete only pages', false)
    .option('--keep-definitions', 'Keep metafield and metaobject definitions', false)
    .action(async (options) => {
      await cleanupTargetStore(options);
    });
}

async function resetForTesting(options) {
  const { sourceShop, targetShop } = await getShops(options);
  
  console.log('\n' + formatShopPair(sourceShop, targetShop, 'Reset for testing'));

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
    force: true,
    silent: true  // We're already showing our own message
  });

  // Step 2: Reset database
  console.log(chalk.cyan('\nStep 2: Resetting database...'));
  const dbPath = join(homedir(), '.metasync', `${sourceShop.name}__to__${targetShop.name}.db`);
  const dbWalPath = dbPath + '-wal';
  const dbShmPath = dbPath + '-shm';
  
  process.stdout.write(`  Deleting ${dbPath}... `);
  
  if (existsSync(dbPath)) {
    unlinkSync(dbPath);
  }
  
  if (existsSync(dbWalPath)) {
    unlinkSync(dbWalPath);
  }
  
  if (existsSync(dbShmPath)) {
    unlinkSync(dbShmPath);
  }
  
  console.log(chalk.green('done'));
}

async function cleanupTargetStore(options) {
  const targetShop = options.targetShop || 
    (options.target ? { name: options.target, url: options.target } : 
    (await getShops(options)).targetShop);
    
  const client = createShopifyClient(targetShop);
  
  // Determine what to delete
  const deleteAll = !options.products && !options.metaobjects && !options.collections && !options.files && !options.pages;
  const toDelete = {
    products: deleteAll || options.products,
    metaobjects: deleteAll || options.metaobjects,
    collections: deleteAll || options.collections,
    files: deleteAll || options.files,
    pages: deleteAll || options.pages
  };

  // Only show header and details if not in silent mode
  if (!options.silent) {
    console.log(chalk.bold(`\n🧹 Cleaning target store: ${targetShop.name}`));
    if (options.keepDefinitions) {
      console.log(chalk.yellow('  Keeping: Metafield and metaobject definitions'));
    }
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
    process.stdout.write('  Deleting products... ');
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
        console.log(chalk.green(`done (${productCount} products)`));
      }
    } catch (error) {
      console.log(chalk.yellow(`failed: ${error.message}`));
    }
  }

  // Delete metaobjects
  if (toDelete.metaobjects) {
    process.stdout.write('  Deleting metaobjects... ');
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
      console.log(chalk.green(`done (${metaobjectCount} metaobjects)`));
    } catch (error) {
      console.log(chalk.yellow(`failed: ${error.message}`));
    }
  }

  // Delete collections
  if (toDelete.collections) {
    process.stdout.write('  Deleting collections... ');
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
        console.log(chalk.green(`done (0 collections)`));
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
        console.log(chalk.green(`done (${collectionCount} collections)`));
      }
    } catch (error) {
      console.log(chalk.yellow(`failed: ${error.message}`));
    }
  }

  // Delete files
  if (toDelete.files) {
    process.stdout.write('  Deleting files... ');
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
        console.log(chalk.green(`done (${fileCount} files)`));
      } else {
        console.log(chalk.green('done (0 files)'));
      }
    } catch (error) {
      console.log(chalk.yellow(`failed: ${error.message}`));
    }
  }

  // Delete pages
  if (toDelete.pages) {
    process.stdout.write('  Deleting pages... ');
    try {
      // Get all pages
      const pagesQuery = `
        query GetPages {
          pages(first: 250) {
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
      
      const pagesResult = await client.request(pagesQuery, {});
      const pages = pagesResult.data.pages.edges.map(e => e.node);
      
      if (pages.length === 0) {
        console.log(chalk.green(`done (0 pages)`));
      } else {
        // Delete in batches of 10 using aliased mutations
        const batchSize = 10;
        let pageCount = 0;
        
        for (let i = 0; i < pages.length; i += batchSize) {
          const batch = pages.slice(i, Math.min(i + batchSize, pages.length));
          
          // Build batch mutation with aliases
          const mutations = batch.map((page, index) => `
            page${index}: pageDelete(id: "${page.id}") {
              deletedPageId
              userErrors {
                field
                message
              }
            }
          `).join('\n');
          
          const batchMutation = `
            mutation DeletePagesBatch {
              ${mutations}
            }
          `;
          
          try {
            const result = await client.request(batchMutation, {});
            
            // Count successful deletions
            for (let j = 0; j < batch.length; j++) {
              const deleteResult = result.data[`page${j}`];
              if (deleteResult.deletedPageId) {
                pageCount++;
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
        
        totalDeleted += pageCount;
        console.log(chalk.green(`done (${pageCount} pages)`));
      }
    } catch (error) {
      console.log(chalk.yellow(`failed: ${error.message}`));
    }
  }
}

async function runEndToEndTest(options) {
  // Set default shop names if not provided
  options.source = options.source || 'demo-source';
  options.target = options.target || 'demo-target';
  
  // Load shop configurations properly
  const { sourceShop, targetShop } = await getShops(options);
  
  console.log('\n' + formatShopPair(sourceShop, targetShop, 'End-to-End Test'));

  const testResults = {
    cleanup: false,
    reset: false,
    sync: false,
    verification: false
  };

  try {
    // Step 1: Cleanup target store
    console.log(chalk.cyan('Step 1: Cleanup'));
    await cleanupTargetStore({
      targetShop,  // Pass the full shop object
      force: true,
      verbose: options.verbose,
      silent: true  // Suppress the header since we're showing our own
    });
    testResults.cleanup = true;
    console.log(chalk.green('  ✓ Cleanup completed successfully\n'));

    // Step 2: Reset database
    console.log(chalk.cyan('Step 2: Reset Database'));
    console.log(chalk.gray('  Deleting and recreating SQLite database...'));
    
    const dbPath = join(homedir(), '.metasync', `${sourceShop.name}__to__${targetShop.name}.db`);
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
    console.log(chalk.gray(`  Running sync from ${sourceShop.name} to ${targetShop.name}...`));
    
    try {
      const cmd = `./cli.js sync --source ${sourceShop.name} --target ${targetShop.name} --fresh`;
      execSync(cmd, { stdio: options.verbose ? 'inherit' : 'pipe' });
      testResults.sync = true;
      console.log(chalk.green('  ✓ Sync completed successfully\n'));
    } catch (error) {
      throw new Error(`Sync failed: ${error.message}`);
    }

    // Step 4: Verify data
    console.log(chalk.cyan('Step 4: Verify Data'));
    
    const sourceClient = createShopifyClient(sourceShop);
    const targetClient = createShopifyClient(targetShop);
    const db = new SyncDatabase(sourceShop.name, targetShop.name);
    const resolver = new ReferenceResolver(db, targetClient);
    
    // Run verification checks
    process.stdout.write(chalk.gray('  1. Checking test product exists... '));
    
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
    
    if (!product) {
      console.log(chalk.red('failed'));
      throw new Error('Test product not found in target store');
    }
    console.log(chalk.green('verified'));
    
    // Check metafields
    process.stdout.write(chalk.gray('  2. Checking product metafields... '));
    if (!product.metafields || product.metafields.edges.length === 0) {
      console.log(chalk.yellow('none found'));
    } else {
      console.log(chalk.green(`verified (${product.metafields.edges.length} metafields)`));
      
      // Check variant reference
      process.stdout.write(chalk.gray('  3. Checking variant reference integrity... '));
      const variantRef = product.metafields.edges.find(
        e => e.node.key === 'main_variant' && e.node.type === 'variant_reference'
      );
      
      if (variantRef) {
        const mainVariantGid = variantRef.node.value;
        const targetVariant = await resolver.getTargetResource(mainVariantGid, 'productVariant');
        
        if (!targetVariant) {
          console.log(chalk.red('failed'));
          throw new Error(`Referenced variant ${mainVariantGid} not found in target store`);
        }
        
        if (targetVariant.title !== 'Default Title') {
          console.log(chalk.red('failed'));
          throw new Error(`Expected variant title to be "Default Title" but got "${targetVariant.title}"`);
        }
        
        console.log(chalk.green('verified'));
      } else {
        console.log(chalk.gray('skipped (no variant reference)'));
      }
    }
    
    // Check collections
    process.stdout.write(chalk.gray('  4. Checking collections synced... '));
    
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
    
    if (collections.length === 0) {
      console.log(chalk.red('failed'));
      throw new Error('No collections found in target store');
    }
    console.log(chalk.green(`verified (${collections.length} collections)`));
    
    testResults.verification = true;
    console.log(chalk.green('  ✓ All verification checks passed\n'));
    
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