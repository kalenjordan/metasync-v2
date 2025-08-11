import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

// Helper to generate a batched mutation for multiple collections
function generateBatchedMutation(operations) {
  const mutations = [];
  const variableDeclarations = [];
  
  operations.forEach((op, i) => {
    variableDeclarations.push(`$input${i}: CollectionInput!`);
    
    if (op.isUpdate) {
      mutations.push(`
        collection${i}: collectionUpdate(input: $input${i}) {
          collection {
            id
            handle
            title
          }
          userErrors {
            field
            message
          }
        }
      `);
    } else {
      mutations.push(`
        collection${i}: collectionCreate(input: $input${i}) {
          collection {
            id
            handle
            title
          }
          userErrors {
            field
            message
          }
        }
      `);
    }
  });
  
  return `
    mutation BatchCollectionOperations(${variableDeclarations.join(', ')}) {
      ${mutations.join('\n')}
    }
  `;
}

export class CollectionsApplyBatched {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.targetMetafieldDefinitions = null;
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  async loadTargetMetafieldDefinitions() {
    if (this.targetMetafieldDefinitions) return;
    
    this.targetMetafieldDefinitions = new Map();
    
    const query = `
      query GetMetafieldDefinitions($ownerType: MetafieldOwnerType!, $cursor: String) {
        metafieldDefinitions(ownerType: $ownerType, first: 250, after: $cursor) {
          edges {
            node {
              id
              namespace
              key
              ownerType
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;
    
    // Load PRODUCT and PRODUCTVARIANT metafield definitions for collection rules
    const ownerTypes = ['PRODUCT', 'PRODUCTVARIANT'];
    
    for (const ownerType of ownerTypes) {
      let cursor = null;
      let hasNextPage = true;
      
      while (hasNextPage) {
        try {
          const response = await this.targetClient.request(query, {
            variables: { ownerType, cursor }
          });
          
          const { edges, pageInfo } = response.data.metafieldDefinitions;
          
          for (const edge of edges) {
            const def = edge.node;
            const key = `${def.namespace}.${def.key}_${ownerType}`;
            this.targetMetafieldDefinitions.set(key, def);
          }
          
          hasNextPage = pageInfo.hasNextPage;
          cursor = pageInfo.endCursor;
        } catch (error) {
          break;
        }
      }
    }
  }
  
  mapMetafieldDefinition(namespace, key, ownerType) {
    const lookupKey = `${namespace}.${key}_${ownerType}`;
    return this.targetMetafieldDefinitions?.get(lookupKey);
  }
  
  prepareCollectionInput(collection) {
    const existingMap = this.db.getIdMapByHandle('collection', collection.handle);
    
    const input = {
      title: collection.title,
      handle: collection.handle,
      descriptionHtml: collection.descriptionHtml,
      sortOrder: collection.sortOrder
    };
    
    // Add SEO if present
    if (collection.seo) {
      input.seo = {
        title: collection.seo.title,
        description: collection.seo.description
      };
    }
    
    // Add metafields if present
    if (collection.metafields && collection.metafields.length > 0) {
      input.metafields = collection.metafields.map(mf => ({
        namespace: mf.namespace,
        key: mf.key,
        value: mf.value,
        type: mf.type
      }));
    }
    
    // Handle rules with metafield mappings
    if (collection.ruleSet?.rules && collection.ruleSet.rules.length > 0) {
      const mappedRules = [];
      
      for (const rule of collection.ruleSet.rules) {
        const mappedRule = { ...rule };
        
        // Map metafield definition references in conditions
        if (rule.column === 'VARIANT_METAFIELD' || rule.column === 'PRODUCT_METAFIELD') {
          const parts = rule.condition.split('.');
          if (parts.length === 2) {
            const [namespace, key] = parts;
            const ownerType = rule.column === 'VARIANT_METAFIELD' ? 'PRODUCTVARIANT' : 'PRODUCT';
            const targetDef = this.mapMetafieldDefinition(namespace, key, ownerType);
            
            if (targetDef) {
              mappedRule.condition = targetDef.id;
            }
          }
        }
        
        mappedRules.push(mappedRule);
      }
      
      input.ruleSet = {
        appliedDisjunctively: collection.ruleSet.appliedDisjunctively,
        rules: mappedRules
      };
    }
    
    // Add image if present
    if (collection.image?.originalSrc) {
      input.image = {
        src: collection.image.originalSrc,
        altText: collection.image.altText
      };
    }
    
    // Add ID for updates
    const isUpdate = !!existingMap?.target_gid;
    if (isUpdate) {
      input.id = existingMap.target_gid;
    }
    
    return {
      input,
      isUpdate,
      collection
    };
  }
  
  async processBatch(collections, verbose = false) {
    const operations = [];
    const batchInputs = {};
    
    // Prepare all collection inputs
    for (let i = 0; i < collections.length; i++) {
      const prepared = this.prepareCollectionInput(collections[i]);
      operations.push({
        index: i,
        isUpdate: prepared.isUpdate,
        collection: prepared.collection
      });
      batchInputs[`input${i}`] = prepared.input;
    }
    
    // Generate and execute batched mutation
    const batchMutation = generateBatchedMutation(operations);
    const result = await this.targetClient.request(batchMutation, {
      variables: batchInputs
    });
    
    // Process results
    const results = {
      created: 0,
      updated: 0,
      errors: 0,
      failed: []
    };
    
    for (const op of operations) {
      const resultKey = `collection${op.index}`;
      const collectionResult = result.data[resultKey];
      
      if (collectionResult.userErrors && collectionResult.userErrors.length > 0) {
        results.errors++;
        results.failed.push({
          collection: op.collection,
          errors: collectionResult.userErrors
        });
      } else {
        if (op.isUpdate) {
          results.updated++;
        } else {
          // Store ID mapping for new collections
          this.db.setIdMap(
            'collection',
            op.collection.id,
            collectionResult.collection.id,
            op.collection.handle
          );
          results.created++;
        }
        
        if (verbose) {
          const action = op.isUpdate ? 'Updated' : 'Created';
          const color = op.isUpdate ? chalk.blue : chalk.green;
          console.log(color(`      ✓ ${action}: ${op.collection.title}`));
        }
      }
    }
    
    return results;
  }
  
  async apply(verbose = false, batchSize = 10) {
    const cursor = this.db.getCursor('collections_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.gray(`  Batch size: ${batchSize} collections per request`));
    console.log(chalk.gray('  Using pre-computed mappings from "ms map" command'));
    
    // Load target metafield definitions for mapping collection rules
    await this.loadTargetMetafieldDefinitions();
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    // Get total count of collections to process
    let totalCollectionCount = 0;
    try {
      const countResult = this.db.db.prepare(`
        SELECT COUNT(*) as count FROM source_collections WHERE updated_at > ?
      `).get(syncedThrough);
      totalCollectionCount = countResult.count;
      if (totalCollectionCount > 0) {
        console.log(chalk.gray(`  ${totalCollectionCount} collections to process`));
      }
    } catch (e) {
      // Count failed, continue without it
    }
    
    let totalApplied = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalErrors = 0;
    let lastSuccessfulSync = syncedThrough;
    let processedCount = 0;
    
    const pageSize = batchSize * 2; // Fetch more than batch size to keep pipeline full
    let hasMore = true;
    
    while (hasMore) {
      const collections = this.db.getCollectionsAfter(lastSuccessfulSync, pageSize);
      
      if (collections.length === 0) {
        hasMore = false;
        break;
      }
      
      // Process collections in batches
      for (let i = 0; i < collections.length; i += batchSize) {
        const batch = collections.slice(i, i + batchSize);
        processedCount += batch.length;
        
        // Show batch progress inline
        const progressText = totalCollectionCount > 0
          ? `  Processing batch (${processedCount} of ${totalCollectionCount})...`
          : `  Processing batch (${processedCount})...`;
        process.stdout.write('\r' + chalk.gray(progressText));
        
        try {
          const results = await this.processBatch(batch, verbose);
          
          totalCreated += results.created;
          totalUpdated += results.updated;
          totalApplied += results.created + results.updated;
          
          // Handle errors
          if (results.failed.length > 0) {
            totalErrors += results.failed.length;
            
            // Clear the progress line and report error
            process.stdout.write('\r' + ' '.repeat(80) + '\r');
            
            // Report the first error in detail
            const firstError = results.failed[0];
            console.error(chalk.red(`\n❌ Error processing collection: ${firstError.collection.handle}`));
            console.error(chalk.red(`   Error message: ${firstError.errors.map(e => e.message).join(', ')}`));
            
            console.log(chalk.yellow('\n📋 Collection Details:'));
            console.log(chalk.gray(`   Handle: ${firstError.collection.handle}`));
            console.log(chalk.gray(`   Title: ${firstError.collection.title}`));
            console.log(chalk.gray(`   Source GID: ${firstError.collection.id}`));
            
            console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
            console.log(chalk.cyan('   metasync sync apply'));
            
            // Update cursor to last successful item before failing
            if (lastSuccessfulSync !== syncedThrough) {
              this.db.setCursor('collections_apply', lastSuccessfulSync);
              console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
            }
            
            return {
              applied: totalApplied,
              created: totalCreated,
              updated: totalUpdated,
              errors: totalErrors,
              stopped: true,
              failedAt: firstError.collection.handle
            };
          }
          
          // Update last successful sync to the last collection in the batch
          lastSuccessfulSync = batch[batch.length - 1].updated_at;
          
        } catch (error) {
          totalErrors++;
          
          // Clear the progress line
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          
          // Use error handler with stack trace
          handleError(
            error instanceof SyncError ? error : new SyncError(`Batch processing failed: ${error.message}`, { batch }),
            'BATCH_PROCESS',
            batch[0],
            false // Don't exit, we handle it here
          );
          
          console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
          console.log(chalk.cyan('   metasync sync apply'));
          
          // Update cursor to last successful item before failing
          if (lastSuccessfulSync !== syncedThrough) {
            this.db.setCursor('collections_apply', lastSuccessfulSync);
            console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
          }
          
          return {
            applied: totalApplied,
            created: totalCreated,
            updated: totalUpdated,
            errors: totalErrors,
            stopped: true
          };
        }
      }
      
      // Update cursor after processing all batches
      this.db.setCursor('collections_apply', lastSuccessfulSync);
      
      if (hasMore && collections.length < pageSize) {
        hasMore = false;
      }
    }
    
    // Clear the progress line
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    
    console.log(chalk.green(`  ✓ Applied ${totalApplied} collections`));
    if (totalCreated > 0) {
      console.log(chalk.green(`    Created: ${totalCreated}`));
    }
    if (totalUpdated > 0) {
      console.log(chalk.blue(`    Updated: ${totalUpdated}`));
    }
    if (totalErrors > 0) {
      console.log(chalk.red(`    Errors: ${totalErrors}`));
    }
    
    return {
      applied: totalApplied,
      created: totalCreated,
      updated: totalUpdated,
      errors: totalErrors
    };
  }
}