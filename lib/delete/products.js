import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

function generateBatchDeleteMutation(productIds) {
  const mutations = [];
  const variableDeclarations = [];
  
  productIds.forEach((id, i) => {
    variableDeclarations.push(`$id${i}: ID!`);
    mutations.push(`
      delete${i}: productDelete(input: { id: $id${i} }) {
        deletedProductId
        userErrors {
          field
          message
        }
      }
    `);
  });
  
  return `
    mutation BatchProductDelete(${variableDeclarations.join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

export class ProductsDelete {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async deleteBatch(productIds) {
    const batchVariables = {};
    productIds.forEach((id, i) => {
      batchVariables[`id${i}`] = id;
    });
    
    const mutation = generateBatchDeleteMutation(productIds);
    
    try {
      // Use the base client directly to bypass error handling for batch operations
      const baseClient = this.targetClient._baseClient || this.targetClient;
      const result = await baseClient.request(mutation, {
        variables: batchVariables
      });
      
      const results = {
        deleted: 0,
        errors: []
      };
      
      // Check if we have the expected data structure
      if (!result.data) {
        throw new Error('No data in response');
      }
      
      productIds.forEach((id, i) => {
        const deleteResult = result.data[`delete${i}`];
        if (!deleteResult) {
          throw new Error(`Missing delete result for index ${i}`);
        }
        
        if (deleteResult.userErrors && deleteResult.userErrors.length > 0) {
          // Check if the error is just "Product does not exist" - treat as success
          const isNotExistError = deleteResult.userErrors.every(
            err => err.message === 'Product does not exist'
          );
          
          if (isNotExistError) {
            // Product already deleted, count as success
            results.deleted++;
          } else {
            results.errors.push({
              id,
              errors: deleteResult.userErrors
            });
          }
        } else {
          results.deleted++;
        }
      });
      
      return results;
    } catch (error) {
      throw new SyncError(`Batch delete failed: ${error.message}`);
    }
  }
  
  async deleteProducts(options = {}) {
    const { limit = null, verbose = false, batchSize = 10 } = options;
    
    console.log(chalk.bold('\n🗑️  Deleting synced products from target store'));
    
    if (limit) {
      console.log(chalk.yellow(`  Limited to ${limit} deletions`));
    }
    
    // Get all synced products from database that have target_gid
    const syncedProducts = this.db.db.prepare(`
      SELECT source_gid, target_gid, handle 
      FROM id_maps 
      WHERE resource_type = 'product' AND target_gid IS NOT NULL
      ${limit ? `LIMIT ${limit}` : ''}
    `).all();
    
    if (syncedProducts.length === 0) {
      console.log(chalk.gray('  No synced products found to delete'));
      return {
        deleted: 0,
        errors: 0
      };
    }
    
    console.log(chalk.gray(`  Found ${syncedProducts.length} synced products to delete`));
    console.log(chalk.cyan(`  Deleting ${syncedProducts.length} products...`));
    
    let totalDeleted = 0;
    let totalErrors = 0;
    
    // Process deletions in batches
    for (let i = 0; i < syncedProducts.length; i += batchSize) {
      const batch = syncedProducts.slice(i, i + batchSize);
      const batchIds = batch.map(p => p.target_gid);
      
      process.stdout.write('\r' + chalk.gray(`  Processing batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(syncedProducts.length / batchSize)}...`));
      
      try {
        const results = await this.deleteBatch(batchIds);
        totalDeleted += results.deleted;
        totalErrors += results.errors.length;
        
        if (verbose) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          batch.forEach((product) => {
            const deleteResult = results.errors.find(e => e.id === product.target_gid);
            if (!deleteResult) {
              console.log(chalk.green(`    ✓ Deleted: ${product.handle}`));
              // Remove from id_maps
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'product' AND source_gid = ?
              `).run(product.source_gid);
            } else {
              console.log(chalk.red(`    ✗ Failed: ${product.handle} - ${deleteResult.errors.map(e => e.message).join(', ')}`));
            }
          });
        } else {
          // Remove successful deletions from id_maps
          batch.forEach(product => {
            const hasError = results.errors.find(e => e.id === product.target_gid);
            if (!hasError) {
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'product' AND source_gid = ?
              `).run(product.source_gid);
            }
          });
        }
        
        if (results.errors.length > 0) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          console.error(chalk.red(`  ✗ ${results.errors.length} errors in batch`));
        }
      } catch (error) {
        process.stdout.write('\r' + ' '.repeat(80) + '\r');
        totalErrors += batch.length;
        handleError(error, 'BATCH_DELETE', batch[0], false);
      }
    }
    
    // Clear progress line
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    
    // Summary
    console.log(chalk.green(`\n✓ Delete operation complete`));
    console.log(chalk.green(`  Deleted: ${totalDeleted} products`));
    if (totalErrors > 0) {
      console.log(chalk.red(`  Errors: ${totalErrors}`));
    }
    
    return {
      deleted: totalDeleted,
      errors: totalErrors
    };
  }
}