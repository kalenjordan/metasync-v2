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

const GET_COLLECTION_BY_HANDLE = `
  query GetCollectionByHandle($handle: String!) {
    collectionByHandle(handle: $handle) {
      id
      handle
    }
  }
`;

export class CollectionsApply {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
    this.targetMetafieldDefinitions = null;
    this.collectionHandleCache = new Map();
  }
  
  async loadExistingCollections() {
    if (this.collectionHandleCache.size > 0) return; // Already loaded
    
    console.log(chalk.gray('  Loading existing collections from target...'));
    
    const query = `
      query GetCollections($first: Int!, $after: String) {
        collections(first: $first, after: $after) {
          edges {
            node {
              id
              handle
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;
    
    let cursor = null;
    let hasNextPage = true;
    let count = 0;
    
    while (hasNextPage) {
      try {
        const response = await this.targetClient.request(query, {
          variables: { first: 250, after: cursor }
        });
        
        const { edges, pageInfo } = response.data.collections;
        
        for (const edge of edges) {
          const collection = edge.node;
          this.collectionHandleCache.set(collection.handle, collection);
          count++;
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        console.log(chalk.yellow(`    Warning: Could not load collections: ${error.message}`));
        break;
      }
    }
    
    console.log(chalk.gray(`    Loaded ${count} existing collections`));
  }
  
  findExistingCollection(handle) {
    return this.collectionHandleCache.get(handle) || null;
  }
  
  async loadTargetMetafieldDefinitions() {
    if (this.targetMetafieldDefinitions) return;
    
    console.log(chalk.gray('  Loading target metafield definitions...'));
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
          console.log(chalk.yellow(`    Warning: Could not load ${ownerType} metafield definitions: ${error.message}`));
          break;
        }
      }
    }
    
    console.log(chalk.gray(`    Loaded ${this.targetMetafieldDefinitions.size} metafield definitions`));
  }
  
  findTargetMetafieldDefinition(namespace, key, ownerType) {
    const lookupKey = `${namespace}.${key}_${ownerType}`;
    return this.targetMetafieldDefinitions?.get(lookupKey);
  }
  
  async apply(verbose = false) {
    const cursor = this.db.getCursor('collections_apply');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
    console.log(chalk.cyan('Applying collections to target...'));
    
    // Load existing collections from target to avoid individual lookups
    await this.loadExistingCollections();
    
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
    let absolutePosition = 0;
    
    const pageSize = 50;
    let hasMore = true;
    
    while (hasMore) {
      const collections = this.db.getCollectionsAfter(lastSuccessfulSync, pageSize);
      
      if (collections.length === 0) {
        hasMore = false;
        break;
      }
      
      console.log(chalk.gray(`  Processing batch of ${collections.length} collections...`));
      
      for (let i = 0; i < collections.length; i++) {
        const collection = collections[i];
        absolutePosition++;
        
        // Show progress with absolute numbering
        if (!verbose) {
          // Clear the entire line first, then write the new status
          process.stdout.clearLine(0);
          process.stdout.cursorTo(0);
          const progressText = totalCollectionCount > 0 
            ? `    Processing (${absolutePosition}/${totalCollectionCount}): ${collection.handle.substring(0, 50)}...`
            : `    Processing (${absolutePosition}): ${collection.handle.substring(0, 50)}...`;
          process.stdout.write(chalk.gray(progressText));
        } else {
          const progressText = totalCollectionCount > 0
            ? `    Processing (${absolutePosition}/${totalCollectionCount}): ${collection.handle}`
            : `    Processing (${absolutePosition}): ${collection.handle}`;
          console.log(chalk.gray(progressText));
        }
        try {
          // First check our ID map
          let existingMap = this.db.getIdMapByHandle('collection', collection.handle);
          
          // If no mapping exists, check if the collection exists in the target store
          if (!existingMap || !existingMap.target_gid) {
            const existingCollection = this.findExistingCollection(collection.handle);
            if (existingCollection) {
              // Store the mapping for future use
              this.db.setIdMap(
                'collection',
                collection.id,
                existingCollection.id,
                collection.handle
              );
              existingMap = { target_gid: existingCollection.id };
              
              if (verbose) {
                console.log(chalk.yellow(`    Found existing collection in target: ${collection.handle}`));
              }
            }
          }
          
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
              rules: collection.ruleSet.rules.map(rule => {
                const ruleInput = {
                  column: rule.column,
                  condition: rule.condition,
                  relation: rule.relation
                };
                
                // If this rule references a metafield definition, we need to map the conditionObjectId
                if ((rule.column === 'PRODUCT_METAFIELD_DEFINITION' || rule.column === 'VARIANT_METAFIELD_DEFINITION') 
                    && rule.conditionObject?.metafieldDefinition) {
                  
                  const sourceMetafield = rule.conditionObject.metafieldDefinition;
                  const ownerType = rule.column === 'PRODUCT_METAFIELD_DEFINITION' ? 'PRODUCT' : 'PRODUCTVARIANT';
                  
                  // Look up the target metafield definition
                  const targetMetafieldDef = this.findTargetMetafieldDefinition(
                    sourceMetafield.namespace,
                    sourceMetafield.key,
                    ownerType
                  );
                  
                  if (targetMetafieldDef) {
                    // Add the conditionObjectId for the target metafield definition
                    ruleInput.conditionObjectId = targetMetafieldDef.id;
                    
                    if (verbose) {
                      console.log(chalk.gray(`      Mapped metafield rule: ${sourceMetafield.namespace}.${sourceMetafield.key} → ${targetMetafieldDef.id}`));
                    }
                  } else {
                    console.log(chalk.yellow(`      Warning: Could not find metafield definition ${sourceMetafield.namespace}.${sourceMetafield.key} (${ownerType}) in target`));
                    console.log(chalk.yellow(`      Skipping rule for column: ${rule.column}, condition: ${rule.condition}`));
                    // Skip this rule if we can't map the metafield definition
                    return null;
                  }
                }
                
                return ruleInput;
              }).filter(r => r !== null) // Remove null rules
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
              console.log(chalk.blue(`      ✓ Updated: ${collection.title}`));
            } else if (absolutePosition % 10 === 0 || i === collections.length - 1) {
              // Clear line and show progress with absolute numbers
              process.stdout.clearLine(0);
              process.stdout.cursorTo(0);
              const progressText = totalCollectionCount > 0
                ? `    ✓ Processed ${absolutePosition}/${totalCollectionCount} (${totalCreated} created, ${totalUpdated} updated)`
                : `    ✓ Processed ${absolutePosition} (${totalCreated} created, ${totalUpdated} updated)`;
              console.log(chalk.blue(progressText));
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
              console.log(chalk.green(`      ✓ Created: ${collection.title}`));
            } else if (absolutePosition % 10 === 0 || i === collections.length - 1) {
              // Clear line and show progress with absolute numbers
              process.stdout.clearLine(0);
              process.stdout.cursorTo(0);
              const progressText = totalCollectionCount > 0
                ? `    ✓ Processed ${absolutePosition}/${totalCollectionCount} (${totalCreated} created, ${totalUpdated} updated)`
                : `    ✓ Processed ${absolutePosition} (${totalCreated} created, ${totalUpdated} updated)`;
              console.log(chalk.green(progressText));
            }
          }
          
          totalApplied++;
          lastSuccessfulSync = collection.updated_at;
          
        } catch (error) {
          totalErrors++;
          
          // Clear the processing line if not in verbose mode
          if (!verbose) {
            process.stdout.write('\r' + ' '.repeat(60) + '\r');
          }
          
          console.error(chalk.red(`\n❌ Error processing collection: ${collection.handle}`));
          console.error(chalk.red(`   Error message: ${error.message}`));
          
          // Output detailed collection information for debugging
          console.log(chalk.yellow('\n📋 Collection Details:'));
          console.log(chalk.gray(`   Handle: ${collection.handle}`));
          console.log(chalk.gray(`   Title: ${collection.title}`));
          console.log(chalk.gray(`   Source GID: ${collection.id}`));
          console.log(chalk.gray(`   Updated at: ${collection.updated_at}`));
          
          if (collection.ruleSet) {
            console.log(chalk.gray(`   Type: Smart Collection`));
            console.log(chalk.gray(`   Rules: ${JSON.stringify(collection.ruleSet.rules, null, 2)}`));
          } else {
            console.log(chalk.gray(`   Type: Manual Collection`));
          }
          
          if (collection.metafields && collection.metafields.length > 0) {
            console.log(chalk.yellow('\n   Metafields:'));
            for (const mf of collection.metafields) {
              console.log(chalk.gray(`     - ${mf.namespace}.${mf.key}: ${mf.value} (${mf.type})`));
            }
          }
          
          if (input) {
            console.log(chalk.yellow('\n📤 Input sent to API:'));
            console.log(chalk.gray(JSON.stringify(input, null, 2)));
          }
          
          // Check if this was a validation error about metafield definitions
          if (error.message.includes('metafield definition')) {
            console.log(chalk.yellow('\n⚠️  This appears to be a metafield definition issue.'));
            console.log(chalk.yellow('   Ensure all metafield definitions are created in the target store first.'));
            console.log(chalk.yellow('   Run: metasync list-metafields -o COLLECTION -n <namespace>'));
          }
          
          console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
          console.log(chalk.cyan('   metasync sync apply'));
          
          // Update cursor to last successful item before failing
          if (lastSuccessfulSync !== syncedThrough) {
            this.db.setCursor('collections_apply', lastSuccessfulSync);
            console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
          }
          
          // Return early to stop processing
          return {
            applied: totalApplied,
            created: totalCreated,
            updated: totalUpdated,
            errors: totalErrors,
            stopped: true,
            failedAt: collection.handle
          };
        }
      }
      
      // Clear the progress line after each batch
      if (!verbose) {
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
      }
      
      // Update cursor after each page
      this.db.setCursor('collections_apply', lastSuccessfulSync);
      
      if (hasMore && collections.length < pageSize) {
        hasMore = false;
      }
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