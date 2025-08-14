import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

function generateBatchDeleteMutation(collectionIds) {
  const mutations = [];
  const variableDeclarations = [];
  
  collectionIds.forEach((id, i) => {
    variableDeclarations.push(`$id${i}: ID!`);
    mutations.push(`
      delete${i}: collectionDelete(input: { id: $id${i} }) {
        deletedCollectionId
        userErrors {
          field
          message
        }
      }
    `);
  });
  
  return `
    mutation BatchCollectionDelete(${variableDeclarations.join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

export class CollectionsDelete {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async deleteBatch(collectionIds) {
    const batchVariables = {};
    collectionIds.forEach((id, i) => {
      batchVariables[`id${i}`] = id;
    });
    
    const mutation = generateBatchDeleteMutation(collectionIds);
    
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
      
      collectionIds.forEach((id, i) => {
        const deleteResult = result.data[`delete${i}`];
        if (!deleteResult) {
          throw new Error(`Missing delete result for index ${i}`);
        }
        
        if (deleteResult.userErrors && deleteResult.userErrors.length > 0) {
          // Check if the error is just "Collection does not exist" - treat as success
          const isNotExistError = deleteResult.userErrors.every(
            err => err.message === 'Collection does not exist'
          );
          
          if (isNotExistError) {
            // Collection already deleted, count as success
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
  
  async deleteCollections(options = {}) {
    const { limit = null, verbose = false, batchSize = 10 } = options;
    
    console.log(chalk.bold('\n🗑️  Deleting synced collections from target store'));
    
    if (limit) {
      console.log(chalk.yellow(`  Limited to ${limit} deletions`));
    }
    
    // Get all synced collections from database that have target_gid
    const syncedCollections = this.db.db.prepare(`
      SELECT source_gid, target_gid, handle 
      FROM id_maps 
      WHERE resource_type = 'collection' AND target_gid IS NOT NULL
      ${limit ? `LIMIT ${limit}` : ''}
    `).all();
    
    if (syncedCollections.length === 0) {
      console.log(chalk.gray('  No synced collections found to delete'));
      return {
        deleted: 0,
        errors: 0
      };
    }
    
    console.log(chalk.gray(`  Found ${syncedCollections.length} synced collections to delete`));
    console.log(chalk.cyan(`  Deleting ${syncedCollections.length} collections...`));
    
    let totalDeleted = 0;
    let totalErrors = 0;
    
    // Process deletions in batches
    for (let i = 0; i < syncedCollections.length; i += batchSize) {
      const batch = syncedCollections.slice(i, i + batchSize);
      const batchIds = batch.map(c => c.target_gid);
      
      process.stdout.write('\r' + chalk.gray(`  Processing batch ${Math.floor(i / batchSize) + 1}...`));
      
      try {
        const results = await this.deleteBatch(batchIds);
        totalDeleted += results.deleted;
        totalErrors += results.errors.length;
        
        if (verbose) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          batch.forEach((collection) => {
            const deleteResult = results.errors.find(e => e.id === collection.target_gid);
            if (!deleteResult) {
              console.log(chalk.green(`    ✓ Deleted: ${collection.handle}`));
              // Remove from id_maps
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'collection' AND source_gid = ?
              `).run(collection.source_gid);
            } else {
              console.log(chalk.red(`    ✗ Failed: ${collection.handle} - ${deleteResult.errors.map(e => e.message).join(', ')}`));
            }
          });
        } else {
          // Remove successful deletions from id_maps
          batch.forEach(collection => {
            const hasError = results.errors.find(e => e.id === collection.target_gid);
            if (!hasError) {
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'collection' AND source_gid = ?
              `).run(collection.source_gid);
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
    console.log(chalk.green(`  Deleted: ${totalDeleted} collections`));
    if (totalErrors > 0) {
      console.log(chalk.red(`  Errors: ${totalErrors}`));
    }
    
    return {
      deleted: totalDeleted,
      errors: totalErrors
    };
  }
}