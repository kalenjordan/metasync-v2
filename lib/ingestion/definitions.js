import chalk from 'chalk';
import { formatSyncMessage } from '../utils/date-formatter.js';
import { IngestionBase } from '../base/ingestion-base.js';

const GET_METAFIELD_DEFINITIONS = `
  query GetMetafieldDefinitions($first: Int!, $after: String, $ownerType: MetafieldOwnerType!, $query: String) {
    metafieldDefinitions(first: $first, after: $after, ownerType: $ownerType, query: $query) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          namespace
          key
          name
          description
          ownerType
          type {
            name
            category
          }
          validationStatus
          validations {
            name
            type
            value
          }
          pinnedPosition
          access {
            admin
            storefront
          }
        }
      }
    }
  }
`;

const GET_METAOBJECT_DEFINITIONS_FULL = `
  query GetMetaobjectDefinitions {
    metaobjectDefinitions(first: 250) {
      edges {
        node {
          id
          type
          name
          description
          access {
            admin
            storefront
          }
          fieldDefinitions {
            key
            name
            description
            required
            type {
              name
              category
            }
            validations {
              name
              value
            }
          }
        }
      }
    }
  }
`;

export class DefinitionsIngestion extends IngestionBase {
  static METAFIELD_OWNER_TYPES = [
    'PRODUCT',
    'PRODUCTVARIANT',
    'COLLECTION',
    'CUSTOMER',
    'ORDER',
    'DRAFTORDER',
    'PAGE',
    'SHOP',
    'ARTICLE',
    'BLOG',
    'LOCATION',
    'MARKET',
    'COMPANY',
    'COMPANY_LOCATION'
  ];

  constructor(sourceClient, database) {
    super(sourceClient, database, 'definitions');
  }

  _initializeProgressTracker(resourceType, verbose) {
    const progressTracker = this.createProgressTracker();
    progressTracker.resourceType = resourceType;
    progressTracker.showInitial(verbose);
    return progressTracker;
  }

  _completeProgressTracker(progressTracker, totalCreated, totalUpdated, totalIngested, options) {
    const { fresh, verbose } = options;
    const counts = {
      created: totalCreated,
      updated: totalUpdated,
      total: totalIngested
    };
    progressTracker.complete(counts, {
      fresh,
      latestTimestamp: null,
      formatSyncMessage: () => 'since beginning (no time-based filtering)',
      verbose
    });
  }

  _processDefinitionRecord(upsertResult, definitionLabel, verbose, counters) {
    if (upsertResult === 'created') {
      counters.totalCreated++;
    } else {
      counters.totalUpdated++;
    }
    counters.totalIngested++;

    if (verbose) {
      const action = upsertResult === 'created' ? 'Created' : 'Updated';
      console.log(chalk.gray(`    ${action}: ${definitionLabel}`));
    }
  }

  _handleIngestionError(progressTracker, errorMessage, verbose, error) {
    progressTracker.clear(verbose);
    console.error(chalk.red(`\n❌ ${errorMessage}: ${error.message}`));
    throw error;
  }

  async ingestMetafieldDefinitions(verbose = false, fresh = false) {
    const progressTracker = this._initializeProgressTracker('metafield definitions', verbose);

    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    
    const counters = { totalIngested, totalCreated, totalUpdated };

    for (const ownerType of DefinitionsIngestion.METAFIELD_OWNER_TYPES) {
      let hasMore = true;
      let endCursor = null;
      let typeCount = 0;
      
      while (hasMore) {
        try {
          // No query filter - always fetch all definitions
          const response = await this.sourceClient.request(GET_METAFIELD_DEFINITIONS, {
            variables: {
              first: 250,
              after: endCursor,
              ownerType: ownerType
            }
          });
          
          const { edges, pageInfo } = response.data.metafieldDefinitions;
          
          if (edges.length === 0) {
            hasMore = false;
            break;
          }
          
          for (const edge of edges) {
            const definition = edge.node;
            const result = this.db.upsertSourceMetafieldDefinition(definition);
            const label = `${definition.namespace}.${definition.key} (${definition.ownerType})`;

            this._processDefinitionRecord(result, label, verbose, counters);
            typeCount++;
          }
          
          endCursor = pageInfo.endCursor;
          hasMore = pageInfo.hasNextPage;
          
        } catch (error) {
          if (error.message.includes('Invalid value') || error.message.includes('not supported')) {
            if (verbose) {
              console.log(chalk.gray(`    Skipping ${ownerType} (not available)`));
            }
            break;
          }

          this._handleIngestionError(
            progressTracker,
            `Error ingesting metafield definitions for ${ownerType}`,
            verbose,
            error
          );
        }
      }
      
      if (typeCount > 0) {
        progressTracker.update(counters.totalIngested, null, verbose);
      }
    }

    this._completeProgressTracker(
      progressTracker,
      counters.totalCreated,
      counters.totalUpdated,
      counters.totalIngested,
      { fresh, verbose }
    );

    return counters.totalIngested;
  }
  
  async ingestMetaobjectDefinitions(verbose = false) {
    const progressTracker = this._initializeProgressTracker('metaobject definitions', verbose);

    const counters = {
      totalIngested: 0,
      totalCreated: 0,
      totalUpdated: 0
    };
    
    try {
      const response = await this.sourceClient.request(GET_METAOBJECT_DEFINITIONS_FULL, {});
      const definitions = response.data.metaobjectDefinitions.edges.map(e => e.node);
      
      for (const definition of definitions) {
        const result = this.db.upsertSourceMetaobjectDefinition(definition);
        const label = `${definition.name} (${definition.type})`;

        this._processDefinitionRecord(result, label, verbose, counters);
      }

      progressTracker.update(counters.totalIngested, null, verbose);
      
    } catch (error) {
      this._handleIngestionError(
        progressTracker,
        'Error ingesting metaobject definitions',
        verbose,
        error
      );
    }

    this._completeProgressTracker(
      progressTracker,
      counters.totalCreated,
      counters.totalUpdated,
      counters.totalIngested,
      { fresh: false, verbose }
    );

    return counters.totalIngested;
  }
  
  async ingest(verbose = false, fresh = false) {
    const metafieldCount = await this.ingestMetafieldDefinitions(verbose, fresh);
    const metaobjectCount = await this.ingestMetaobjectDefinitions(verbose);
    
    return {
      metafieldDefinitions: metafieldCount,
      metaobjectDefinitions: metaobjectCount
    };
  }
}