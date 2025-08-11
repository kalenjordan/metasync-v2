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

export class CollectionsApply {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async apply(verbose = false) {
    const cursor = this.db.getCursor('collections_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.cyan('Applying collections to target...'));
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
    }
    
    let totalApplied = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalErrors = 0;
    let lastSuccessfulSync = syncedThrough;
    
    const pageSize = 50;
    let hasMore = true;
    
    while (hasMore) {
      const collections = this.db.getCollectionsAfter(lastSuccessfulSync, pageSize);
      
      if (collections.length === 0) {
        hasMore = false;
        break;
      }
      
      if (!verbose) {
        process.stdout.write(chalk.gray(`\r  Processing ${collections.length} collections...`));
      } else {
        console.log(chalk.gray(`  Processing ${collections.length} collections...`));
      }
      
      for (const collection of collections) {
        try {
          const existingMap = this.db.getIdMapByHandle('collection', collection.handle);
          
          const input = {
            title: collection.title,
            handle: collection.handle,
            descriptionHtml: collection.descriptionHtml
          };
          
          // Add image if present
          if (collection.image) {
            input.image = {
              src: collection.image.originalSrc,
              altText: collection.image.altText
            };
          }
          
          // Smart collections with rules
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
          let isNew = false;
          
          if (existingMap?.target_gid) {
            // Update existing collection
            input.id = existingMap.target_gid;
            result = await this.targetClient.request(UPDATE_COLLECTION_MUTATION, {
              variables: { input }
            });
            
            if (result.data.collectionUpdate.userErrors.length > 0) {
              throw new Error(result.data.collectionUpdate.userErrors.map(e => e.message).join(', '));
            }
            
            totalUpdated++;
            if (verbose) {
              console.log(chalk.blue(`    Updated: ${collection.title}`));
            }
          } else {
            // Create new collection
            result = await this.targetClient.request(CREATE_COLLECTION_MUTATION, {
              variables: { input }
            });
            
            if (result.data.collectionCreate.userErrors.length > 0) {
              throw new Error(result.data.collectionCreate.userErrors.map(e => e.message).join(', '));
            }
            
            const newCollection = result.data.collectionCreate.collection;
            
            // Store ID mapping
            this.db.setIdMap(
              'collection',
              collection.id,
              newCollection.id,
              collection.handle
            );
            
            totalCreated++;
            isNew = true;
            if (verbose) {
              console.log(chalk.green(`    Created: ${collection.title}`));
            }
          }
          
          totalApplied++;
          lastSuccessfulSync = collection.updated_at;
          
        } catch (error) {
          totalErrors++;
          console.error(chalk.red(`\n    Error processing collection ${collection.handle}: ${error.message}`));
          
          // Continue with next collection
          if (collections.indexOf(collection) === collections.length - 1) {
            // This was the last collection in the page, update cursor anyway
            lastSuccessfulSync = collection.updated_at;
          }
        }
      }
      
      // Update cursor after each page
      this.db.setCursor('collections_apply', lastSuccessfulSync);
      
      if (hasMore && collections.length < pageSize) {
        hasMore = false;
      }
    }
    
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(60) + '\r');
    }
    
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