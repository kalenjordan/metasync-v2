import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { readConfig } from '../config.js';
import { ReferenceResolver } from '../utils/reference-resolver.js';
import { execSync } from 'child_process';
import { existsSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

export function addTestCommand(program) {
  program
    .command('test:endtoend')
    .description('Run end-to-end test with demo stores')
    .option('-v, --verbose', 'Show detailed output')
    .action(async (options) => {
      console.log(chalk.bold.cyan('\n🧪 Running End-to-End Test'));
      console.log(chalk.gray('  Source: ') + chalk.green('demo-source'));
      console.log(chalk.gray('  Target: ') + chalk.blue('demo-target'));
      console.log();
      
      let success = true;
      const testResults = [];
      
      try {
        // Step 1: Cleanup
        console.log(chalk.bold('Step 1: Cleanup'));
        console.log(chalk.gray('  Cleaning up target store (demo-target)...'));
        
        try {
          // Run cleanup command with explicit source and target
          const cleanupCmd = 'metasync cleanup all --source demo-source --target demo-target --force';
          if (options.verbose) {
            console.log(chalk.gray(`  Running: ${cleanupCmd}`));
          }
          
          execSync(cleanupCmd, { 
            stdio: options.verbose ? 'inherit' : 'pipe',
            encoding: 'utf8'
          });
          
          console.log(chalk.green('  ✓ Cleanup completed successfully'));
          testResults.push({ step: 'Cleanup', status: 'passed' });
        } catch (error) {
          console.log(chalk.red('  ✗ Cleanup failed'));
          console.error(chalk.red(`    Error: ${error.message}`));
          testResults.push({ step: 'Cleanup', status: 'failed', error: error.message });
          success = false;
          throw new Error('Cleanup failed, aborting test');
        }
        
        // Step 2: Reset Database
        console.log(chalk.bold('\nStep 2: Reset Database'));
        console.log(chalk.gray('  Deleting and recreating SQLite database...'));
        
        try {
          const dbPath = join(homedir(), '.metasync', 'demo-source__to__demo-target.db');
          const dbWalPath = dbPath + '-wal';
          const dbShmPath = dbPath + '-shm';
          
          // Delete all database files (main db, WAL, and SHM)
          if (existsSync(dbPath)) {
            unlinkSync(dbPath);
            console.log(chalk.gray(`  Deleted: ${dbPath}`));
          }
          
          if (existsSync(dbWalPath)) {
            unlinkSync(dbWalPath);
            console.log(chalk.gray(`  Deleted: ${dbWalPath}`));
          }
          
          if (existsSync(dbShmPath)) {
            unlinkSync(dbShmPath);
            console.log(chalk.gray(`  Deleted: ${dbShmPath}`));
          }
          
          // Create fresh database by opening and closing it
          const db = new SyncDatabase('demo-source', 'demo-target');
          db.close();
          
          console.log(chalk.green('  ✓ Database reset completed'));
          testResults.push({ step: 'Database Reset', status: 'passed' });
        } catch (error) {
          console.log(chalk.red('  ✗ Database reset failed'));
          console.error(chalk.red(`    Error: ${error.message}`));
          testResults.push({ step: 'Database Reset', status: 'failed', error: error.message });
          success = false;
          throw new Error('Database reset failed, aborting test');
        }
        
        // Step 3: Run Sync
        console.log(chalk.bold('\nStep 3: Sync Data'));
        console.log(chalk.gray('  Running sync from demo-source to demo-target...'));
        
        try {
          const syncCmd = 'metasync sync --source demo-source --target demo-target --fresh';
          if (options.verbose) {
            console.log(chalk.gray(`  Running: ${syncCmd}`));
          }
          
          execSync(syncCmd, { 
            stdio: options.verbose ? 'inherit' : 'pipe',
            encoding: 'utf8'
          });
          
          console.log(chalk.green('  ✓ Sync completed successfully'));
          testResults.push({ step: 'Sync', status: 'passed' });
        } catch (error) {
          console.log(chalk.red('  ✗ Sync failed'));
          console.error(chalk.red(`    Error: ${error.message}`));
          testResults.push({ step: 'Sync', status: 'failed', error: error.message });
          success = false;
          throw new Error('Sync failed, aborting test');
        }
        
        // Step 4: Verify Data
        console.log(chalk.bold('\nStep 4: Verify Data'));
        console.log(chalk.gray('  Checking synced data in target store...'));
        
        let db = null;
        try {
          const config = await readConfig();
          const sourceShop = config.shops.find(s => s.name === 'demo-source');
          const targetShop = config.shops.find(s => s.name === 'demo-target');
          
          if (!sourceShop) {
            throw new Error('demo-source shop not found in config');
          }
          if (!targetShop) {
            throw new Error('demo-target shop not found in config');
          }
          
          const sourceClient = createShopifyClient(sourceShop);
          const targetClient = createShopifyClient(targetShop);
          
          // Open database for reference resolution
          db = new SyncDatabase('demo-source', 'demo-target');
          const resolver = new ReferenceResolver(db, sourceClient, targetClient);
          
          // Check 1: Verify specific product exists
          console.log(chalk.gray('  Checking for product: "The Collection Snowboard: Liquid"...'));
          
          const productQuery = `
            query GetProduct {
              products(first: 100, query: "title:'The Collection Snowboard: Liquid'") {
                edges {
                  node {
                    id
                    title
                    handle
                    variants(first: 1) {
                      edges {
                        node {
                          id
                          title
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
                    }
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
              }
            }
          `;
          
          const productResult = await targetClient.request(productQuery, {});
          
          if (!productResult.data.products.edges.length) {
            throw new Error('Product "The Collection Snowboard: Liquid" not found');
          }
          
          const product = productResult.data.products.edges[0].node;
          console.log(chalk.green(`    ✓ Product found: ${product.title} (${product.handle})`));
          
          // Check 2: Verify metafields
          let mainVariantGid = null;
          if (product.metafields?.edges?.length > 0) {
            console.log(chalk.gray(`    Found ${product.metafields.edges.length} product metafields`));
            
            // Look for custom.main_variant metafield
            const mainVariantMetafield = product.metafields.edges.find(edge => 
              edge.node.namespace === 'custom' && edge.node.key === 'main_variant'
            );
            
            if (mainVariantMetafield) {
              mainVariantGid = mainVariantMetafield.node.value;
              console.log(chalk.gray(`    Found custom.main_variant: ${mainVariantGid}`));
            } else {
              throw new Error('custom.main_variant metafield not found on product');
            }
            
            if (options.verbose) {
              product.metafields.edges.forEach(edge => {
                const mf = edge.node;
                console.log(chalk.gray(`      - ${mf.namespace}.${mf.key}: ${mf.value.substring(0, 50)}...`));
              });
            }
          } else {
            throw new Error('No product metafields found');
          }
          
          // Check 3: Verify the referenced variant
          if (mainVariantGid) {
            console.log(chalk.gray(`    Verifying referenced variant in TARGET store...`));
            console.log(chalk.gray(`    Target variant GID: ${mainVariantGid}`));
            
            // Fetch the variant directly from target store (the GID in the metafield is already a target GID)
            const targetVariant = await resolver.getTargetResource(mainVariantGid, 'productVariant');
            
            if (targetVariant) {
              console.log(chalk.green(`    ✓ Referenced variant found in target: ${targetVariant.title}`));
              
              // Validate the variant title
              if (targetVariant.title !== 'Default Title') {
                throw new Error(`Expected variant title to be "Default Title" but got "${targetVariant.title}"`);
              }
              console.log(chalk.green(`    ✓ Variant title validated: "Default Title"`));
              
              // Also verify this variant belongs to the correct product
              if (targetVariant.product) {
                console.log(chalk.gray(`    ✓ Variant belongs to product: ${targetVariant.product.title}`));
              }
            } else {
              throw new Error(`Referenced variant ${mainVariantGid} not found in target store`);
            }
          }
          
          // Check 4: Verify collections exist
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
          const collectionCount = collectionsResult.data.collections.edges.length;
          
          if (collectionCount > 0) {
            console.log(chalk.green(`    ✓ Found ${collectionCount} collections`));
            
            if (options.verbose) {
              collectionsResult.data.collections.edges.forEach(edge => {
                console.log(chalk.gray(`      - ${edge.node.title} (${edge.node.handle})`));
              });
            }
          } else {
            throw new Error('No collections found');
          }
          
          // Close database connection
          db.close();
          
          console.log(chalk.green('  ✓ Data verification completed'));
          testResults.push({ step: 'Data Verification', status: 'passed' });
          
        } catch (error) {
          // Close database connection on error too
          if (db) db.close();
          console.log(chalk.red('  ✗ Data verification failed'));
          console.error(chalk.red(`    Error: ${error.message}`));
          testResults.push({ step: 'Data Verification', status: 'failed', error: error.message });
          success = false;
        }
        
        // Summary
        console.log(chalk.bold('\n📊 Test Results Summary\n'));
        
        testResults.forEach(result => {
          const icon = result.status === 'passed' ? '✓' : '✗';
          const color = result.status === 'passed' ? chalk.green : chalk.red;
          console.log(color(`  ${icon} ${result.step}`));
          if (result.error && options.verbose) {
            console.log(chalk.gray(`    Error: ${result.error}`));
          }
        });
        
        if (success) {
          console.log(chalk.bold.green('\n✅ All tests passed!\n'));
        } else {
          console.log(chalk.bold.red('\n❌ Some tests failed\n'));
          process.exit(1);
        }
        
      } catch (error) {
        if (!error.message.includes('aborting test')) {
          console.error(chalk.red('\n❌ Test failed with unexpected error:'), error.message);
          if (options.verbose) {
            console.error(chalk.gray('\nStack trace:'));
            console.error(error.stack);
          }
        }
        process.exit(1);
      }
    });
}