import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

function generateBatchDeleteMutation(metaobjectIds) {
  const mutations = [];
  const variableDeclarations = [];
  
  metaobjectIds.forEach((id, i) => {
    variableDeclarations.push(`$id${i}: ID!`);
    mutations.push(`
      delete${i}: metaobjectDelete(id: $id${i}) {
        deletedId
        userErrors {
          field
          message
        }
      }
    `);
  });
  
  return `
    mutation BatchMetaobjectDelete(${variableDeclarations.join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

export class MetaobjectsDelete {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async deleteBatch(metaobjectIds) {
    const batchVariables = {};
    metaobjectIds.forEach((id, i) => {
      batchVariables[`id${i}`] = id;
    });
    
    const mutation = generateBatchDeleteMutation(metaobjectIds);
    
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
      
      metaobjectIds.forEach((id, i) => {
        const deleteResult = result.data[`delete${i}`];
        if (!deleteResult) {
          throw new Error(`Missing delete result for index ${i}`);
        }
        
        if (deleteResult.userErrors && deleteResult.userErrors.length > 0) {
          // Check if the error is just "Metaobject does not exist" - treat as success
          const isNotExistError = deleteResult.userErrors.every(
            err => err.message === 'Metaobject does not exist' || err.message === 'Metaobject not found'
          );
          
          if (isNotExistError) {
            // Metaobject already deleted, count as success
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
  
  async deleteMetaobjects(options = {}) {
    const { limit = null, verbose = false, batchSize = 10, type = null } = options;
    
    console.log(chalk.bold('\n🗑️  Deleting synced metaobjects from target store'));
    
    if (limit) {
      console.log(chalk.yellow(`  Limited to ${limit} deletions`));
    }
    
    if (type) {
      console.log(chalk.cyan(`  Filtering to type: ${type}`));
    }
    
    // Get all synced metaobjects from database that have target_gid
    let query = `
      SELECT m.source_gid, m.target_gid, m.aux_key as type_handle
      FROM id_maps m
      WHERE m.resource_type = 'metaobject' AND m.target_gid IS NOT NULL
    `;
    
    if (type) {
      query += ` AND m.aux_key LIKE '${type}:%'`;
    }
    
    if (limit) {
      query += ` LIMIT ${limit}`;
    }
    
    const syncedMetaobjects = this.db.db.prepare(query).all();
    
    if (syncedMetaobjects.length === 0) {
      console.log(chalk.gray('  No synced metaobjects found to delete'));
      return {
        deleted: 0,
        errors: 0
      };
    }
    
    // Parse type and handle from aux_key
    const metaobjectsWithDetails = syncedMetaobjects.map(m => {
      const [metaType, handle] = m.type_handle ? m.type_handle.split(':') : ['unknown', 'unknown'];
      return {
        ...m,
        type: metaType,
        handle: handle
      };
    });
    
    console.log(chalk.gray(`  Found ${syncedMetaobjects.length} synced metaobjects to delete`));
    
    // Group by type for better logging
    const typeGroups = {};
    metaobjectsWithDetails.forEach(m => {
      if (!typeGroups[m.type]) {
        typeGroups[m.type] = 0;
      }
      typeGroups[m.type]++;
    });
    
    Object.entries(typeGroups).forEach(([metaType, count]) => {
      console.log(chalk.gray(`    ${metaType}: ${count}`));
    });
    
    console.log(chalk.cyan(`  Deleting ${syncedMetaobjects.length} metaobjects...`));
    
    let totalDeleted = 0;
    let totalErrors = 0;
    
    // Process deletions in batches
    for (let i = 0; i < metaobjectsWithDetails.length; i += batchSize) {
      const batch = metaobjectsWithDetails.slice(i, i + batchSize);
      const batchIds = batch.map(m => m.target_gid);
      
      process.stdout.write('\r' + chalk.gray(`  Processing batch ${Math.floor(i / batchSize) + 1}...`));
      
      try {
        const results = await this.deleteBatch(batchIds);
        totalDeleted += results.deleted;
        totalErrors += results.errors.length;
        
        if (verbose) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          batch.forEach((metaobject) => {
            const deleteResult = results.errors.find(e => e.id === metaobject.target_gid);
            if (!deleteResult) {
              console.log(chalk.green(`    ✓ Deleted: ${metaobject.type}:${metaobject.handle}`));
              // Remove from id_maps
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'metaobject' AND source_gid = ?
              `).run(metaobject.source_gid);
            } else {
              console.log(chalk.red(`    ✗ Failed: ${metaobject.type}:${metaobject.handle} - ${deleteResult.errors.map(e => e.message).join(', ')}`));
            }
          });
        } else {
          // Remove successful deletions from id_maps
          batch.forEach(metaobject => {
            const hasError = results.errors.find(e => e.id === metaobject.target_gid);
            if (!hasError) {
              this.db.db.prepare(`
                DELETE FROM id_maps 
                WHERE resource_type = 'metaobject' AND source_gid = ?
              `).run(metaobject.source_gid);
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
    console.log(chalk.green(`  Deleted: ${totalDeleted} metaobjects`));
    if (totalErrors > 0) {
      console.log(chalk.red(`  Errors: ${totalErrors}`));
    }
    
    return {
      deleted: totalDeleted,
      errors: totalErrors
    };
  }
}