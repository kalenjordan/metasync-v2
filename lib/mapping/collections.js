import chalk from 'chalk';
import { clearLine, cursorTo } from '../utils/terminal.js';

export class CollectionsMapper {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }

  async mapCollections(verbose = false) {
    process.stdout.write(chalk.cyan('  Mapping collections from target store...'));
    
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
    let totalMapped = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let pageCount = 0;
    
    while (hasNextPage) {
      try {
        pageCount++;
        process.stdout.write(chalk.gray(`\r  Loading collections... (page ${pageCount}, ${totalMapped} loaded so far)`));
        
        const response = await this.targetClient.request(query, {
          variables: { first: 250, after: cursor }
        });
        
        const { edges, pageInfo } = response.data.collections;
        
        for (const edge of edges) {
          const collection = edge.node;
          
          // Check if we have a source collection with this handle
          const sourceCollection = this.db.db.prepare(`
            SELECT source_gid FROM source_collections WHERE handle = ?
          `).get(collection.handle);
          
          if (sourceCollection) {
            // Create or update the ID mapping
            const result = this.db.setIdMap('collection', sourceCollection.source_gid, collection.id, collection.handle);
            
            if (result === 'created') {
              totalCreated++;
            } else {
              totalUpdated++;
            }
            
            totalMapped++;
            
            if (verbose) {
              console.log(chalk.gray(`\n    ${result === 'created' ? 'Created mapping' : 'Updated mapping'}: ${collection.handle}`));
            }
          }
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        clearLine();
        cursorTo(0);
        console.log(chalk.yellow(`  Warning: Could not load collections: ${error.message}`));
        break;
      }
    }
    
    clearLine();
    cursorTo(0);
    // Clear the "Mapping..." line and replace with the result
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    console.log(chalk.green(`  ✓ Mapped ${totalMapped} collections (${totalCreated} created, ${totalUpdated} updated)`));
    
    return { mapped: totalMapped };
  }
}