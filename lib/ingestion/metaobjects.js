import chalk from 'chalk';
import { IngestionBase } from '../base/ingestion-base.js';
import { ReferenceExtractor } from './reference-extractor.js';
import { SyncError, handleError } from '../utils/error-handler.js';
import { OutputFormatter } from '../utils/output.js';
import { formatSyncMessage } from '../utils/date-formatter.js';

const GET_METAOBJECTS_QUERY = `
  query GetMetaobjects($first: Int!, $after: String, $type: String!, $query: String) {
    metaobjects(first: $first, after: $after, type: $type, query: $query) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          handle
          type
          updatedAt
          fields {
            key
            type
            value
          }
        }
      }
    }
  }
`;

const GET_METAOBJECT_DEFINITIONS = `
  query GetMetaobjectDefinitions {
    metaobjectDefinitions(first: 250) {
      edges {
        node {
          type
          name
          fieldDefinitions {
            key
            name
            type {
              name
            }
          }
        }
      }
    }
  }
`;

export class MetaobjectsIngestion extends IngestionBase {
  constructor(sourceClient, database) {
    super(sourceClient, database, 'metaobjects');
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  showCompletionMessage(counts, fresh = false) {
    const { total = 0, created = 0, updated = 0, syncedThrough } = counts;
    const message = `✓ Ingested ${total} ${this.resourceType} (${created} created, ${updated} updated)`;
    
    // For metaobjects, show date-based relative time since Shopify only uses date portion
    let finalMessage;
    if (fresh || !syncedThrough) {
      // Fresh sync or no previous cursor - fetching from beginning
      finalMessage = `${message} - since beginning`;
    } else {
      // Show relative date from when we last synced
      const date = new Date(syncedThrough);
      const now = new Date();
      const daysDiff = Math.floor((now - date) / (1000 * 60 * 60 * 24));
      
      if (daysDiff === 0) {
        finalMessage = `${message} - since ~today`;
      } else if (daysDiff === 1) {
        finalMessage = `${message} - since ~1 day ago`;
      } else if (daysDiff > 1) {
        finalMessage = `${message} - since ~${daysDiff} days ago`;
      } else {
        // For future dates or same day
        finalMessage = `${message} - since ~today`;
      }
    }
    
    console.log(chalk.green('  ' + finalMessage));
  }

  async ingest(verbose = false, limit = null, fresh = false) {
    if (fresh) {
      // Clear all metaobject type cursors
      this.db.clearCursorsLike('metaobjects:%');
    }

    this.showInitialProgress(verbose);

    try {
      // First get all metaobject definitions
      const defsResponse = await this.sourceClient.request(GET_METAOBJECT_DEFINITIONS, {});
      const definitions = this.deduplicateDefinitions(
        defsResponse.data.metaobjectDefinitions.edges.map(e => e.node),
        verbose
      );

      let totalIngested = 0;
      let totalCreated = 0;
      let totalUpdated = 0;
      let oldestSyncedThrough = null;

      // Ingest metaobjects for each type
      for (const definition of definitions) {
        if (limit && totalIngested >= limit) {
          if (verbose) {
            console.log(chalk.yellow(`  Reached limit of ${limit} metaobjects`));
          }
          break;
        }

        const typeResults = await this.ingestType(definition, verbose, limit ? limit - totalIngested : null, fresh);
        totalIngested += typeResults.total;
        totalCreated += typeResults.created;
        totalUpdated += typeResults.updated;

        // Track the oldest synced_through timestamp across all types
        if (typeResults.syncedThrough) {
          if (!oldestSyncedThrough || typeResults.syncedThrough < oldestSyncedThrough) {
            oldestSyncedThrough = typeResults.syncedThrough;
          }
        }

        this.updateProgress(totalIngested, verbose);
      }

      const results = {
        total: totalIngested,
        created: totalCreated,
        updated: totalUpdated,
        syncedThrough: oldestSyncedThrough
      };

      this.clearProgress(verbose);
      this.showCompletionMessage(results, fresh);

      return results;
    } catch (error) {
      this.clearProgress(verbose);
      const enhancedError = new SyncError(
        `Failed to fetch metaobjects: ${error.message}`,
        { originalError: error.message }
      );
      handleError(enhancedError, 'GET_METAOBJECTS', {}, false);
      throw enhancedError;
    }
  }

  deduplicateDefinitions(definitions, verbose) {
    const seenTypes = new Set();
    const uniqueDefinitions = [];

    for (const def of definitions) {
      if (!seenTypes.has(def.type)) {
        seenTypes.add(def.type);
        uniqueDefinitions.push(def);
      } else if (verbose) {
        console.log(chalk.yellow(`  Warning: Duplicate type ${def.type} (${def.name}) - skipping`));
      }
    }

    return uniqueDefinitions;
  }

  async ingestType(definition, verbose, remainingLimit, fresh = false) {
    // Get type-specific cursor
    const cursorKey = `metaobjects:${definition.type}`;
    const typeCursor = fresh ? null : this.db.getCursor(cursorKey);
    const typeSyncedThrough = typeCursor?.synced_through || null;
    
    let hasMore = true;
    let endCursor = typeCursor?.last_end_cursor || null;
    let totalForType = 0;
    let createdForType = 0;
    let updatedForType = 0;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    const maxPages = 50;
    let pageCount = 0;
    let latestTimestamp = typeSyncedThrough;

    // Build query filter for time-based filtering
    // Note: Shopify's metaobjects query filter only considers the date portion, not time
    let query = null;
    if (!fresh && typeSyncedThrough) {
      query = `updated_at:>'${typeSyncedThrough}'`;
      if (verbose) {
        console.log(chalk.gray(`    Filtering ${definition.type} with query: ${query}`));
      }
    }

    while (hasMore && (!remainingLimit || totalForType < remainingLimit) && pageCount < maxPages) {
      pageCount++;
      const pageSize = remainingLimit ? Math.min(100, remainingLimit - totalForType) : 100;

      try {
        const response = await this.sourceClient.request(GET_METAOBJECTS_QUERY, {
          variables: {
            first: pageSize,
            after: endCursor,
            type: definition.type,
            query
          }
        });

        const { edges, pageInfo } = response.data.metaobjects;

        if (edges.length === 0) {
          emptyPages++;
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            hasMore = false;
            break;
          }
          endCursor = pageInfo.endCursor;
          continue;
        }

        emptyPages = 0;

        for (const edge of edges) {
          const metaobject = edge.node;

          if (metaobject.type !== definition.type) {
            console.error(chalk.red(`\n    ERROR: Expected type ${definition.type} but got ${metaobject.type}`));
            console.error(chalk.red(`    Metaobject: ${JSON.stringify(metaobject).substring(0, 200)}`));
          }

          const result = this.db.upsertSourceMetaobject(metaobject);

          if (result === 'created') {
            createdForType++;
          } else {
            updatedForType++;
          }
          totalForType++

          // Track the latest timestamp for cursor tracking (including skipped items)
          if (metaobject.updatedAt && metaobject.updatedAt > latestTimestamp) {
            latestTimestamp = metaobject.updatedAt;
          }

          // Extract and store references
          if (metaobject.fields) {
              const references = this.referenceExtractor.extractFromMetaobjectFields(metaobject, metaobject.fields);
              if (references.length > 0) {
                const { fileCount, otherCount } = await this.referenceExtractor.storeReferences(references);
                if (verbose && (fileCount > 0 || otherCount > 0)) {
                  console.log(chalk.gray(`      Found ${fileCount} file refs, ${otherCount} other refs`));
                }
              }
            }

          if (verbose) {
            console.log(chalk.gray(`    Ingested: ${metaobject.handle || metaobject.id}`));
          }

          if (remainingLimit && totalForType >= remainingLimit) {
            hasMore = false;
            break;
          }
        }

        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;

        // Save type-specific cursor for resumption
        this.db.setCursor(cursorKey, latestTimestamp, endCursor);

      } catch (error) {
        console.error(chalk.red(`    Error ingesting ${definition.type}: ${error.message}`));
        break;
      }
    }

    return {
      total: totalForType,
      created: createdForType,
      updated: updatedForType,
      latestTimestamp: latestTimestamp,
      syncedThrough: typeSyncedThrough
    };
  }
}
