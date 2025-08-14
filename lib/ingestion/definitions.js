import chalk from 'chalk';
import { formatSyncMessage } from '../utils/date-formatter.js';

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

export class DefinitionsIngestion {
  constructor(sourceClient, database) {
    this.sourceClient = sourceClient;
    this.db = database;
  }
  
  getCursor(resourceType) {
    return this.db.getCursor(resourceType);
  }
  
  saveCursor(resourceType, syncedThrough, endCursor = null) {
    this.db.setCursor(resourceType, syncedThrough, endCursor);
  }
  
  clearCursor(resourceType) {
    this.db.clearCursor(resourceType);
  }
  
  async ingestMetafieldDefinitions(verbose = false, fresh = false) {
    process.stdout.write(chalk.cyan('  Ingesting metafield definitions from source...'));
    
    // Get cursor for resumption
    const cursor = fresh ? null : this.getCursor('metafieldDefinitions');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    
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
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let newSyncedThrough = syncedThrough;
    
    for (const ownerType of ownerTypes) {
      let hasMore = true;
      let endCursor = null;
      let typeCount = 0;
      
      while (hasMore) {
        try {
          const query = syncedThrough === '1970-01-01T00:00:00Z' ? null : `updated_at:>'${syncedThrough}'`;
          const response = await this.sourceClient.request(GET_METAFIELD_DEFINITIONS, {
            variables: {
              first: 250,
              after: endCursor,
              ownerType: ownerType,
              query: query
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
            
            // Track newest updated time (we don't have updatedAt on definitions, so use current time)
            newSyncedThrough = new Date().toISOString();
          }
          
          endCursor = pageInfo.endCursor;
          hasMore = pageInfo.hasNextPage;
          
          // Save progress
          if (totalIngested > 0) {
            this.saveCursor('metafieldDefinitions', newSyncedThrough, endCursor);
          }
          
        } catch (error) {
          // Some owner types might not be available depending on the shop's plan
          if (error.message.includes('Invalid value') || error.message.includes('not supported')) {
            if (verbose) {
              console.log(chalk.gray(`    Skipping ${ownerType} (not available)`));
            }
            break;
          }
          console.error(chalk.red(`Error ingesting metafield definitions for ${ownerType}: ${error.message}`));
          throw error;
        }
      }
      
      if (typeCount > 0 && !verbose) {
        // Don't log individual owner types anymore
      }
    }
    
    // Clear the "Ingesting..." line and replace with the result
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    const message = `  ✓ Ingested ${totalIngested} metafield definitions (${totalCreated} created, ${totalUpdated} updated)`;
    const finalMessage = formatSyncMessage(message, syncedThrough === '1970-01-01T00:00:00Z' ? null : syncedThrough, fresh);
    console.log(chalk.green(finalMessage));
    return totalIngested;
  }
  
  async ingestMetaobjectDefinitions(verbose = false) {
    process.stdout.write(chalk.cyan('  Ingesting metaobject definitions from source...'));
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalSkipped = 0;
    
    try {
      const response = await this.sourceClient.request(GET_METAOBJECT_DEFINITIONS_FULL, {});
      const definitions = response.data.metaobjectDefinitions.edges.map(e => e.node);
      
      for (const definition of definitions) {
        const result = this.db.upsertSourceMetaobjectDefinition(definition);
        
        if (result === 'created') {
          totalCreated++;
          totalIngested++;
        } else if (result === 'updated') {
          totalUpdated++;
          totalIngested++;
        } else if (result === 'skipped') {
          totalSkipped++;
        }
        
        if (verbose && result !== 'skipped') {
          console.log(chalk.gray(`    ${result === 'created' ? 'Created' : 'Updated'}: ${definition.name} (${definition.type})`));
        }
      }
      
    } catch (error) {
      console.error(chalk.red(`Error ingesting metaobject definitions: ${error.message}`));
      throw error;
    }
    
    // Clear the "Ingesting..." line and replace with the result
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    // Metaobject definitions don't support updated_at filtering, always show "full sync"
    const skippedText = totalSkipped > 0 ? `, ${totalSkipped} skipped` : '';
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} metaobject definitions (${totalCreated} created, ${totalUpdated} updated${skippedText}) - full sync`));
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