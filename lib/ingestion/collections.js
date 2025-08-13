import chalk from 'chalk';
import { ReferenceExtractor } from './reference-extractor.js';

const GET_COLLECTIONS_QUERY = `
  query GetCollections($first: Int!, $after: String, $query: String) {
    collections(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          title
          handle
          descriptionHtml
          updatedAt
          image {
            originalSrc
            altText
          }
          ruleSet {
            appliedDisjunctively
            rules {
              column
              condition
              relation
              conditionObject {
                ... on CollectionRuleMetafieldCondition {
                  metafieldDefinition {
                    id
                    namespace
                    key
                    name
                    ownerType
                  }
                }
              }
            }
          }
          metafields(first: 100) {
            edges {
              node {
                namespace
                key
                type
                value
                updatedAt
              }
            }
          }
          products(first: 1) {
            edges {
              node {
                id
              }
            }
          }
        }
      }
    }
  }
`;

export class CollectionsIngestion {
  constructor(sourceClient, database) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursor = fresh ? null : this.db.getCursor('collections');
    let syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    let endCursor = fresh ? null : cursor?.last_end_cursor;
    
    if (cursor && !fresh && verbose) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
      
      // Try to get a count of remaining collections
      try {
        const countQuery = `
          query CountCollections($query: String!) {
            collectionsCount(query: $query) {
              count
            }
          }
        `;
        const countResponse = await this.sourceClient.request(countQuery, {
          variables: { query: `updated_at:>'${syncedThrough}'` }
        });
        const remainingCount = countResponse.data.collectionsCount.count;
        if (verbose && remainingCount > 0) {
          console.log(chalk.gray(`  Approximately ${remainingCount} collections to ingest`));
        }
      } catch (e) {
        // Count query failed, continue without it
      }
    }
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let hasMore = true;
    let pageNumber = 0;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    
    while (hasMore && (!limit || totalIngested < limit)) {
      const query = `updated_at:>'${syncedThrough}'`;
      const pageSize = limit ? Math.min(50, limit - totalIngested) : 50;
      pageNumber++;
      
      process.stdout.write(chalk.cyan(`\r  Ingesting collections`) + ` (${totalIngested})`);
      
      try {
        const response = await this.sourceClient.request(GET_COLLECTIONS_QUERY, {
          variables: {
            first: pageSize,
            after: endCursor,
            query: query
          }
        });
        
        const { edges, pageInfo } = response.data.collections;
        
        if (edges.length === 0) {
          emptyPages++;
          if (verbose) {
            process.stdout.write(chalk.gray(`\r  Page ${pageNumber} empty, checking for more...`));
          }
          
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            hasMore = false;
            process.stdout.write('\r' + ' '.repeat(60) + '\r');
            break;
          }
          
          endCursor = pageInfo.endCursor;
          continue;
        }
        
        emptyPages = 0;
        
        for (const edge of edges) {
          const collection = edge.node;
          const result = this.db.upsertSourceCollection(collection);
          
          if (result === 'created') {
            totalCreated++;
          } else {
            totalUpdated++;
          }
          
          // Also save collection metafields
          if (collection.metafields?.edges?.length > 0) {
            const metafields = collection.metafields.edges.map(e => e.node);
            this.db.upsertSourceMetafields(metafields, collection.id);
            
            // Extract references from metafields
            let totalRefs = { fileCount: 0, otherCount: 0 };
            for (const metafield of metafields) {
              const references = this.referenceExtractor.extractFromMetafield(collection.id, metafield);
              if (references.length > 0) {
                const counts = await this.referenceExtractor.storeReferences(references);
                totalRefs.fileCount += counts.fileCount;
                totalRefs.otherCount += counts.otherCount;
              }
            }
            if ((totalRefs.fileCount > 0 || totalRefs.otherCount > 0) && verbose) {
              console.log(chalk.gray(`    Found ${totalRefs.fileCount} file refs, ${totalRefs.otherCount} other refs in metafields`));
            }
          }
          
          if (verbose) {
            console.log(chalk.gray(`  ${result === 'created' ? 'Created' : 'Updated'}: ${collection.title} (${collection.handle})`));
          }
          
          totalIngested++;
          
          // Update counter
          process.stdout.write(chalk.cyan(`\r  Ingesting collections`) + ` (${totalIngested})`);
        }
        
        const lastCollection = edges[edges.length - 1].node;
        syncedThrough = lastCollection.updatedAt;
        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;
        
        this.db.setCursor('collections', syncedThrough, endCursor);
        
        // Progress is already updated per collection
      } catch (error) {
        if (!verbose) {
          process.stdout.write('\r' + ' '.repeat(60) + '\r');
        }
        console.error(chalk.red(`Error ingesting collections: ${error.message}`));
        throw error;
      }
    }
    
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(60) + '\r');
    }
    
    // Clear progress line and show final result
    process.stdout.write('\r' + ' '.repeat(60) + '\r');
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} collections (${totalCreated} created, ${totalUpdated} updated)`));
    return totalIngested;
  }
}