import chalk from 'chalk';

const CREATE_COLLECTION_MUTATION = `
  mutation CreateCollection($input: CollectionInput!) {
    collectionCreate(input: $input) {
      collection {
        id
        handle
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_COLLECTION_MUTATION = `
  mutation UpdateCollection($input: CollectionInput!) {
    collectionUpdate(input: $input) {
      collection {
        id
        handle
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export class CollectionSync {
  constructor(targetClient, database) {
    this.targetClient = targetClient;
    this.db = database;
  }
  
  async syncCollections(verbose = false) {
    const cursor = this.db.getCursor('collections_sync');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.cyan('Syncing collections to target...'));
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    let totalSynced = 0;
    let totalErrors = 0;
    let lastSuccessfulSync = syncedThrough;
    
    const pageSize = 100;
    let hasMore = true;
    
    while (hasMore) {
      const collections = this.db.getCollectionsAfter(lastSuccessfulSync, pageSize);
      
      if (collections.length === 0) {
        hasMore = false;
        break;
      }
      
      console.log(chalk.gray(`  Processing ${collections.length} collections...`));
      
      let pageMaxUpdatedAt = lastSuccessfulSync;
      let allSuccessful = true;
      
      for (const collection of collections) {
        try {
          const existingMap = this.db.getIdMapByHandle('collection', collection.handle);
          
          const input = {
            title: collection.title,
            handle: collection.handle,
            descriptionHtml: collection.descriptionHtml
          };
          
          if (collection.image) {
            input.image = {
              src: collection.image.originalSrc,
              altText: collection.image.altText
            };
          }
          
          if (collection.ruleSet) {
            input.ruleSet = {
              appliedDisjunctively: collection.ruleSet.appliedDisjunctively,
              rules: collection.ruleSet.rules.map(rule => ({
                column: rule.column,
                condition: rule.condition,
                relation: rule.relation
              }))
            };
          }
          
          let result;
          if (existingMap?.target_gid) {
            input.id = existingMap.target_gid;
            const response = await this.targetClient.request(UPDATE_COLLECTION_MUTATION, {
              variables: { input }
            });
            result = response.data.collectionUpdate;
            
            if (verbose) {
              console.log(chalk.gray(`    Updated: ${collection.title}`));
            }
          } else {
            const response = await this.targetClient.request(CREATE_COLLECTION_MUTATION, {
              variables: { input }
            });
            result = response.data.collectionCreate;
            
            if (verbose) {
              console.log(chalk.gray(`    Created: ${collection.title}`));
            }
          }
          
          if (result.userErrors?.length > 0) {
            const errors = result.userErrors.map(e => e.message).join(', ');
            console.error(chalk.red(`    Failed: ${collection.title} - ${errors}`));
            totalErrors++;
            allSuccessful = false;
            break;
          }
          
          if (result.collection) {
            this.db.setIdMap('collection', collection.id, result.collection.id, collection.handle);
            totalSynced++;
            pageMaxUpdatedAt = collection.updatedAt;
          }
          
        } catch (error) {
          console.error(chalk.red(`    Failed: ${collection.title} - ${error.message}`));
          totalErrors++;
          allSuccessful = false;
          break;
        }
      }
      
      if (allSuccessful && pageMaxUpdatedAt > lastSuccessfulSync) {
        lastSuccessfulSync = pageMaxUpdatedAt;
        this.db.setCursor('collections_sync', lastSuccessfulSync);
      } else if (!allSuccessful) {
        console.log(chalk.yellow('  Stopping due to error - will resume from last successful sync'));
        break;
      }
      
      if (collections.length < pageSize) {
        hasMore = false;
      }
    }
    
    console.log(chalk.green(`  ✓ Synced ${totalSynced} collections`));
    if (totalErrors > 0) {
      console.log(chalk.red(`  ✗ Failed ${totalErrors} collections`));
    }
    
    return {
      synced: totalSynced,
      errors: totalErrors
    };
  }
}