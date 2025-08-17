import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';

const LOCATION_CREATE_MUTATION = `
  mutation LocationCreate($input: LocationAddInput!) {
    locationAdd(input: $input) {
      location {
        id
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const GET_LOCATIONS_QUERY = `
  query GetLocations($first: Int!, $after: String) {
    locations(first: $first, after: $after) {
      edges {
        node {
          id
          name
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export class LocationsApply extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'locations');
    this.locationCache = new Map(); // Maps name -> location
  }
  
  async loadExistingLocations(verbose = false) {
    if (this.locationCache.size > 0) return; // Already loaded
    
    let cursor = null;
    let hasNextPage = true;
    let count = 0;
    let pageCount = 0;
    
    while (hasNextPage) {
      try {
        pageCount++;
        if (verbose) {
          process.stdout.write(chalk.gray(`\r      Loading locations... (page ${pageCount}, ${count} loaded so far)`));
        }
        
        const response = await this.targetClient.request(GET_LOCATIONS_QUERY, {
          variables: { first: 250, after: cursor }
        });
        
        const { edges, pageInfo } = response.data.locations;
        
        for (const edge of edges) {
          const location = edge.node;
          this.locationCache.set(location.name, location);
          count++;
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        if (verbose) {
          process.stdout.write('\r' + ' '.repeat(80) + '\r');
          console.log(chalk.yellow(`    Warning: Could not load locations: ${error.message}`));
        }
        break;
      }
    }
    
    // Clear the loading line and show final count
    if (verbose) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
      console.log(chalk.gray(`      Loaded ${count} existing locations`));
    }
  }
  
  findExistingLocation(name) {
    return this.locationCache.get(name) || null;
  }
  
  async resolveLocation(locationName) {
    // Check if location exists in cache
    let location = this.findExistingLocation(locationName);
    
    if (!location) {
      // Check if we have a mapping from a previous creation
      const mapping = this.db.getIdMapByAuxKey('location', locationName);
      if (mapping?.target_gid) {
        return mapping.target_gid;
      }
      
      // Create the location
      if (this.verbose) {
        console.log(chalk.yellow(`    Creating location: ${locationName}`));
      }
      
      try {
        const result = await this.targetClient.request(LOCATION_CREATE_MUTATION, {
          variables: {
            input: {
              name: locationName,
              fulfillsOnlineOrders: true,
              address: {
                countryCode: 'US'
              }
            }
          }
        });
        
        if (result.data.locationAdd.userErrors.length > 0) {
          if (this.verbose) {
            console.log(chalk.red(`      Failed to create location: ${result.data.locationAdd.userErrors.map(e => e.message).join(', ')}`));
          }
          return null;
        }
        
        location = result.data.locationAdd.location;
        
        // Cache the new location
        this.locationCache.set(locationName, location);
        
        // Store the mapping
        this.db.setIdMap('location', null, location.id, locationName);
        
        if (this.verbose) {
          console.log(chalk.green(`      ✓ Created location: ${locationName}`));
        }
      } catch (error) {
        console.log(chalk.red(`      Failed to create location ${locationName}: ${error.message}`));
        return null;
      }
    }
    
    return location.id;
  }
  
  async apply(verbose = false) {
    return this.standardApply(async () => {
      this.verbose = verbose;
      
      const cursor = this.db.getCursor('locations_apply');
      const syncedThrough = cursor?.synced_through || null;
      
      // Load existing locations from target
      await this.loadExistingLocations(verbose);
    
      // Get total count of locations to process
      let totalLocationCount = 0;
      try {
        const countResult = this.db.db.prepare(`
          SELECT COUNT(*) as count FROM source_locations WHERE updated_at > ?
        `).get(syncedThrough || '');
        totalLocationCount = countResult.count;
        if (totalLocationCount > 0 && verbose) {
          console.log(chalk.gray(`    ${totalLocationCount} locations to process`));
        }
      } catch (e) {
        // Count failed, continue without it
      }
      
      let totalCreated = 0;
      let totalUpdated = 0;
      let totalErrors = 0;
      let lastSuccessfulSync = syncedThrough;
      let absolutePosition = 0;
      
      const pageSize = 50;
      let hasMore = true;
      
      while (hasMore) {
        const locations = this.db.getLocationsAfter(lastSuccessfulSync, pageSize);
        
        if (locations.length === 0) {
          hasMore = false;
          break;
        }
        
        if (verbose) {
          console.log(chalk.gray(`    Processing batch of ${locations.length} locations...`));
        }
        
        for (const location of locations) {
          absolutePosition++;
          
          // Update progress indicator for non-verbose mode
          if (!verbose && totalLocationCount > 0) {
            this.updateProgress(absolutePosition, totalLocationCount, verbose);
          }
          
          try {
            // Check if location already exists
            const existing = this.findExistingLocation(location.name);
            
            if (existing) {
              // Location already exists, store mapping
              this.db.setIdMap('location', location.id, existing.id, location.name);
              totalUpdated++;
              if (verbose) {
                console.log(chalk.gray(`    Updated mapping: ${location.name}`));
              }
            } else {
              // Create new location
              const input = {
                name: location.name,
                fulfillsOnlineOrders: location.fulfillsOnlineOrders !== false
              };
              
              // Add address - ensure we have required countryCode
              if (location.address) {
                input.address = {
                  ...location.address,
                  countryCode: location.address.countryCode || 'US'
                };
              } else {
                input.address = {
                  countryCode: 'US'
                };
              }
              
              const result = await this.targetClient.request(LOCATION_CREATE_MUTATION, {
                variables: { input }
              });
              
              if (result.data.locationAdd.userErrors.length > 0) {
                throw new Error(result.data.locationAdd.userErrors.map(e => e.message).join(', '));
              }
              
              const newLocation = result.data.locationAdd.location;
              
              // Cache and store mapping
              this.locationCache.set(location.name, newLocation);
              this.db.setIdMap('location', location.id, newLocation.id, location.name);
              
              totalCreated++;
              if (verbose) {
                console.log(chalk.green(`    ✓ Created: ${location.name}`));
              }
            }
            
            lastSuccessfulSync = location.updated_at;
            
          } catch (error) {
            totalErrors++;
            
            console.error(chalk.red(`\n❌ Error processing location: ${location.name}`));
            console.error(chalk.red(`   Error message: ${error.message}`));
            
            // Output detailed location information for debugging
            console.log(chalk.yellow('\n📋 Location Details:'));
            console.log(chalk.gray(`   Name: ${location.name}`));
            console.log(chalk.gray(`   Source GID: ${location.id}`));
            console.log(chalk.gray(`   Active: ${location.isActive}`));
            console.log(chalk.gray(`   Fulfills Online Orders: ${location.fulfillsOnlineOrders}`));
            
            if (location.address) {
              console.log(chalk.yellow('\n📍 Address:'));
              console.log(chalk.gray(`   Address1: ${location.address.address1 || 'Not provided'}`));
              console.log(chalk.gray(`   City: ${location.address.city || 'Not provided'}`));
              console.log(chalk.gray(`   Province: ${location.address.provinceCode || 'Not provided'}`));
              console.log(chalk.gray(`   Country: ${location.address.countryCode || 'Not provided'}`));
              console.log(chalk.gray(`   ZIP: ${location.address.zip || 'Not provided'}`));
            }
            
            console.log(chalk.red('\n🛑 Stopping sync due to error. Fix the issue and resume with:'));
            console.log(chalk.cyan('   metasync sync apply'));
            
            // Update cursor to last successful item before failing
            if (lastSuccessfulSync !== (cursor?.synced_through || null)) {
              this.db.setCursor('locations_apply', lastSuccessfulSync);
              console.log(chalk.gray(`\n   Progress saved. Will resume from: ${lastSuccessfulSync}`));
            }
            
            // Return early to stop processing with error counts
            return {
              created: totalCreated,
              updated: totalUpdated,
              errors: totalErrors
            };
          }
        }
        
        // Update cursor after each page
        this.db.setCursor('locations_apply', lastSuccessfulSync);
        
        if (hasMore && locations.length < pageSize) {
          hasMore = false;
        }
      }
      
      // Clear progress indicator before showing results
      if (!verbose && totalLocationCount > 0) {
        this.clearProgress(verbose);
      }
      
      return {
        created: totalCreated,
        updated: totalUpdated,
        errors: totalErrors
      };
    }, { verbose });
  }
}