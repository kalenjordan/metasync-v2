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
    // For locations, always start fresh since they don't support time-based filtering
    // We'll always fetch all locations and update them
    const cursor = fresh ? null : this.db.getCursor('locations_ingest');
    const syncedThrough = cursor?.synced_through || null;
    // Always start from beginning for locations since we can't filter by time
    const lastEndCursor = null;
    
    if (verbose && cursor && !fresh) {
      console.log(chalk.gray(`  Re-fetching all locations (no time-based filtering available)`));
    }
    
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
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
          } else {
            totalUpdated++;
          }
          totalIngested++
          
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
        // Don't save endCursor since we always fetch all locations from the beginning
        this.db.setCursor('locations_ingest', newSyncedThrough, null);
        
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
    // Locations don't support updated_at filtering
    const message = `  ✓ Ingested ${totalIngested} locations (${totalCreated} created, ${totalUpdated} updated) - since beginning (no time-based filtering)`;
    console.log(chalk.green(message));
    
    return {
      ingested: totalIngested,
      lastSync: newSyncedThrough
    };
  }
}