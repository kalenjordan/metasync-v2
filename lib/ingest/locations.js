import chalk from 'chalk';
import { clearLine, cursorTo } from '../utils/terminal.js';

const LOCATIONS_QUERY = `
  query GetLocations($first: Int!, $after: String) {
    locations(first: $first, after: $after) {
      edges {
        cursor
        node {
          id
          name
          isActive
          address {
            address1
            address2
            city
            provinceCode
            countryCode
            zip
          }
          fulfillsOnlineOrders
          hasActiveInventory
          shipsInventory
          updatedAt
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export class LocationsIngest {
  constructor(database, sourceClient) {
    this.db = database;
    this.sourceClient = sourceClient;
  }
  
  async ingest(fresh = false, verbose = false) {
    const cursor = fresh ? null : this.db.getCursor('locations_ingest');
    const syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    const lastEndCursor = fresh ? null : cursor?.last_end_cursor;
    
    if (verbose && cursor && !fresh) {
      console.log(chalk.gray(`  Resuming from cursor: ${lastEndCursor || 'beginning'}`));
    }
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalSkipped = 0;
    let endCursor = lastEndCursor;
    let hasNextPage = true;
    let pageCount = 0;
    let newSyncedThrough = syncedThrough;
    
    while (hasNextPage) {
      pageCount++;
      process.stdout.write(chalk.cyan(`\r  Ingesting locations`) + ` (${totalIngested})`);
      
      try {
        const result = await this.sourceClient.request(LOCATIONS_QUERY, {
          variables: {
            first: 250,
            after: endCursor
          }
        });
        
        const { edges, pageInfo } = result.data.locations;
        
        for (const edge of edges) {
          const location = edge.node;
          
          // Store location
          const result = this.db.setLocation(location);
          
          if (result === 'created') {
            totalCreated++;
            totalIngested++;
          } else if (result === 'updated') {
            totalUpdated++;
            totalIngested++;
          } else if (result === 'skipped') {
            totalSkipped++;
          }
          
          // Update progress indicator
          process.stdout.write(chalk.cyan(`\r  Ingesting locations`) + ` (${totalIngested})`);
          
          // Track the latest updated_at for cursor
          if (location.updatedAt > newSyncedThrough) {
            newSyncedThrough = location.updatedAt;
          }
        }
        
        // Update pagination
        hasNextPage = pageInfo.hasNextPage;
        endCursor = pageInfo.endCursor;
        
        // Save progress after each page
        this.db.setCursor('locations_ingest', newSyncedThrough, endCursor);
        
      } catch (error) {
        clearLine();
        cursorTo(0);
        console.error(chalk.red(`\n❌ Error ingesting locations: ${error.message}`));
        
        // Save progress up to this point
        if (totalIngested > 0) {
          console.log(chalk.yellow(`  Progress saved. ${totalIngested} locations ingested before error.`));
        }
        
        throw error;
      }
    }
    
    // Clear the progress line and show final result
    clearLine();
    cursorTo(0);
    const skippedText = totalSkipped > 0 ? `, ${totalSkipped} skipped` : '';
    // Locations don't support updated_at filtering, always show "full sync" like metaobject definitions
    const message = `  ✓ Ingested ${totalIngested} locations (${totalCreated} created, ${totalUpdated} updated${skippedText}) - full sync`;
    console.log(chalk.green(message));
    
    return {
      ingested: totalIngested,
      lastSync: newSyncedThrough
    };
  }
}