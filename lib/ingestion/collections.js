import { IngestionBase } from '../base/ingestion-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { ReferenceExtractor } from './reference-extractor.js';
import { formatSyncMessage } from '../utils/date-formatter.js';
import chalk from 'chalk';

const GET_COLLECTIONS_QUERY = `
  query GetCollections($first: Int!, $after: String, $query: String) {
    collections(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      ${GraphQLBuilder.paginationFragment()}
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
          ${GraphQLBuilder.metafieldsFragment(100)}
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

export class CollectionsIngestion extends IngestionBase {
  constructor(sourceClient, database) {
    super(sourceClient, database, 'collections');
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursorData = fresh ? null : this.getCursorData();
    const syncedThrough = cursorData?.synced_through;
    
    if (cursorData && !fresh && verbose) {
      OutputFormatter.gray(`  Resuming from ${syncedThrough}`);
      await this.showRemainingCount(syncedThrough, verbose);
    }
    
    // Use the new timeBasedPagination method
    return await this.timeBasedPagination(
      GET_COLLECTIONS_QUERY,
      this.processCollection.bind(this),
      {
        verbose,
        limit,
        fresh,
        pageSize: 50,
        maxEmptyPages: 3
      }
    );
  }
  
  async showRemainingCount(syncedThrough, verbose) {
    if (!verbose) return;
    
    try {
      const countQuery = GraphQLBuilder.buildQuery('CountCollections',
        { query: 'String!' },
        'collectionsCount(query: $query) { count }'
      );
      
      const response = await this.sourceClient.request(countQuery, {
        variables: { query: `updated_at:>'${syncedThrough}'` }
      });
      
      const count = response.data.collectionsCount.count;
      if (count > 0) {
        OutputFormatter.gray(`  Approximately ${count} collections to ingest`);
      }
    } catch (e) {
      // Count query failed, continue without it
    }
  }
  
  async processCollection(collection, counts, verbose) {
    const result = this.db.upsertSourceCollection(collection);
    counts[result]++;
    
    // Process metafields
    if (collection.metafields?.edges?.length > 0) {
      const metafields = collection.metafields.edges.map(e => e.node);
      this.db.upsertSourceMetafields(metafields, collection.id);
      await this.extractReferences(collection, metafields, verbose);
    }
    
    if (verbose) {
      const action = result === 'created' ? 'Created' : 'Updated';
      OutputFormatter.gray(`  ${action}: ${collection.title} (${collection.handle})`);
    }
  }
  
  async extractReferences(collection, metafields, verbose) {
    const totalRefs = { fileCount: 0, otherCount: 0 };
    
    for (const metafield of metafields) {
      const references = this.referenceExtractor.extractFromMetafield(collection.id, metafield);
      if (references.length > 0) {
        const counts = await this.referenceExtractor.storeReferences(references);
        totalRefs.fileCount += counts.fileCount;
        totalRefs.otherCount += counts.otherCount;
      }
    }
    
    if (verbose && (totalRefs.fileCount > 0 || totalRefs.otherCount > 0)) {
      OutputFormatter.gray(`    Found ${totalRefs.fileCount} file refs, ${totalRefs.otherCount} other refs`);
    }
  }
}