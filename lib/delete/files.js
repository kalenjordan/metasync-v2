import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

function generateBatchDeleteMutation(fileIds) {
  const mutations = [];
  const variableDeclarations = [];
  
  fileIds.forEach((id, i) => {
    variableDeclarations.push(`$id${i}: ID!`);
    mutations.push(`
      delete${i}: fileDelete(fileIds: [$id${i}]) {
        deletedFileIds
        userErrors {
          field
          message
        }
      }
    `);
  });
  
  return `
    mutation BatchFileDelete(${variableDeclarations.join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

export class FilesDelete {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async deleteBatch(fileIds) {
    const batchVariables = {};
    fileIds.forEach((id, i) => {
      batchVariables[`id${i}`] = id;
    });
    
    const mutation = generateBatchDeleteMutation(fileIds);
    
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
      
      fileIds.forEach((id, i) => {
        const deleteResult = result.data[`delete${i}`];
        if (!deleteResult) {
          throw new Error(`Missing delete result for index ${i}`);
        }
        
        if (deleteResult.userErrors && deleteResult.userErrors.length > 0) {
          // Check if the error is just "File does not exist" or similar - treat as success
          const isNotExistError = deleteResult.userErrors.every(
            err => err.message === 'File does not exist' || 
                   err.message === 'File not found' ||
                   err.message.includes('not found')
          );
          
          if (isNotExistError) {
            // File already deleted, count as success
            results.deleted++;
          } else {
            results.errors.push({
              id,
              errors: deleteResult.userErrors
            });
          }
        } else {
          // Check if the file was actually deleted
          if (deleteResult.deletedFileIds && deleteResult.deletedFileIds.length > 0) {
            results.deleted++;
          } else {
            // No error but also no deletion - might already be deleted
            results.deleted++;
          }
        }
      });
      
      return results;
    } catch (error) {
      throw new SyncError(`Batch delete failed: ${error.message}`);
    }
  }
  
  async deleteFiles(options = {}) {
    const { limit = null, verbose = false, batchSize = 10 } = options;
    
    console.log(chalk.bold('\n🗑️  Deleting synced files from target store'));
    
    if (limit) {
      console.log(chalk.yellow(`  Limited to ${limit} deletions`));
    }
    
    // Get all synced files from database that have target_gid
    const syncedFiles = this.db.db.prepare(`
      SELECT source_gid, target_gid, handle 
      FROM id_maps 
      WHERE resource_type = 'file' AND target_gid IS NOT NULL
      ${limit ? `LIMIT ${limit}` : ''}
    `).all();
    
    if (syncedFiles.length === 0) {
      console.log(chalk.gray('  No synced files found to delete'));
      return {
        deleted: 0,
        errors: 0
      };
    }
    
    console.log(chalk.gray(`  Found ${syncedFiles.length} synced files to delete`));
    console.log(chalk.cyan(`  Deleting ${syncedFiles.length} files...`));
    
    let totalDeleted = 0;
    let totalErrors = 0;
    
    // Process deletions in batches
    for (let i = 0; i < syncedFiles.length; i += batchSize) {
      const batch = syncedFiles.slice(i, i + batchSize);
      const batchIds = batch.map(f => f.target_gid);
      
      process.stdout.write('\r' + chalk.gray(`  Processing batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(syncedFiles.length / batchSize)}...`));
      
      try {
        const results = await this.deleteBatch(batchIds);
        totalDeleted += results.deleted;
        totalErrors += results.errors.length;
        
        if (verbose) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          batch.forEach((file) => {
            const deleteResult = results.errors.find(e => e.id === file.target_gid);
            if (!deleteResult) {
              console.log(chalk.green(`    ✓ Deleted: ${file.handle || file.target_gid}`));
              // Remove from id_maps
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'file' AND source_gid = ?
              `).run(file.source_gid);
            } else {
              console.log(chalk.red(`    ✗ Failed: ${file.handle || file.target_gid} - ${deleteResult.errors.map(e => e.message).join(', ')}`));
            }
          });
        } else {
          // Remove successful deletions from id_maps
          batch.forEach(file => {
            const hasError = results.errors.find(e => e.id === file.target_gid);
            if (!hasError) {
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'file' AND source_gid = ?
              `).run(file.source_gid);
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
    console.log(chalk.green(`  Deleted: ${totalDeleted} files`));
    if (totalErrors > 0) {
      console.log(chalk.red(`  Errors: ${totalErrors}`));
    }
    
    return {
      deleted: totalDeleted,
      errors: totalErrors
    };
  }
}