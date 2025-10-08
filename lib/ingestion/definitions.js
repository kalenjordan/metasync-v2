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
  constructor(sourceClient, database) {
    super(sourceClient, database, 'definitions');
  }
  
  
  async ingestMetafieldDefinitions(verbose = false, fresh = false) {
    // Create progress tracker for this operation
    const progressTracker = this.createProgressTracker();
    progressTracker.resourceType = 'metafield definitions';
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    
    // Show initial progress
    progressTracker.showInitial(verbose);
    
    // Metafield definitions don't support reliable time-based filtering
    // Always fetch all definitions regardless of cursor
    
    // List of owner types to fetch metafield definitions for
    const ownerTypes = [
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
    
    for (const ownerType of ownerTypes) {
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
            
            if (result === 'created') {
              totalCreated++;
            } else {
              totalUpdated++;
            }
            
            if (verbose) {
              console.log(chalk.gray(`    ${result === 'created' ? 'Created' : 'Updated'}: ${definition.namespace}.${definition.key} (${definition.ownerType})`));
            }
            
            typeCount++;
            totalIngested++;
          }
          
          endCursor = pageInfo.endCursor;
          hasMore = pageInfo.hasNextPage;
          
        } catch (error) {
          // Some owner types might not be available depending on the shop's plan
          if (error.message.includes('Invalid value') || error.message.includes('not supported')) {
            if (verbose) {
              console.log(chalk.gray(`    Skipping ${ownerType} (not available)`));
            }
            break;
          }
          
          // Clear progress and show error
          progressTracker.clear(verbose);
          console.error(chalk.red(`\n❌ Error ingesting metafield definitions for ${ownerType}: ${error.message}`));
          throw error;
        }
      }
      
      // Update progress after processing each owner type
      if (typeCount > 0) {
        progressTracker.update(totalIngested, null, verbose);
      }
    }
    
    // Complete progress tracking with final results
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
    
    return totalIngested;
  }
  
  async ingestMetaobjectDefinitions(verbose = false) {
    // Create progress tracker for this operation
    const progressTracker = this.createProgressTracker();
    progressTracker.resourceType = 'metaobject definitions';
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    
    // Show initial progress
    progressTracker.showInitial(verbose);
    
    try {
      const response = await this.sourceClient.request(GET_METAOBJECT_DEFINITIONS_FULL, {});
      const definitions = response.data.metaobjectDefinitions.edges.map(e => e.node);
      
      for (const definition of definitions) {
        const result = this.db.upsertSourceMetaobjectDefinition(definition);
        
        if (result === 'created') {
          totalCreated++;
        } else {
          totalUpdated++;
        }
        totalIngested++;
        
        if (verbose) {
          console.log(chalk.gray(`    ${result === 'created' ? 'Created' : 'Updated'}: ${definition.name} (${definition.type})`));
        }
      }
      
      // Single progress update after processing all definitions
      progressTracker.update(totalIngested, null, verbose);
      
    } catch (error) {
      // Clear progress and show error
      progressTracker.clear(verbose);
      console.error(chalk.red(`\n❌ Error ingesting metaobject definitions: ${error.message}`));
      throw error;
    }
    
    // Complete progress tracking with final results
    const counts = { 
      created: totalCreated, 
      updated: totalUpdated, 
      total: totalIngested 
    };
    progressTracker.complete(counts, {
      fresh: false,
      latestTimestamp: null,
      formatSyncMessage: () => 'since beginning (no time-based filtering)',
      verbose
    });
    
    return totalIngested;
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