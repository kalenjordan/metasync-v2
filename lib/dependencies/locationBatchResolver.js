import { BaseBatchResolver } from './baseBatchResolver.js';
import { GET_LOCATIONS } from '../graphql/shopQueries.js';
import { CREATE_LOCATION } from '../graphql/locationMutations.js';
import chalk from 'chalk';

export class LocationBatchResolver extends BaseBatchResolver {
  constructor(sourceClient, targetClient) {
    super(sourceClient, targetClient, 'name');
    this.entityType = 'location';
  }
  
  async collectDependencies(products) {
    const locationIds = new Set();
    
    products.forEach(product => {
      product.variants?.edges?.forEach(edge => {
        const variant = edge.node;
        variant.inventoryItem?.inventoryLevels?.edges?.forEach(levelEdge => {
          const level = levelEdge.node;
          if (level.location?.id) {
            locationIds.add(level.location.id);
          }
        });
      });
    });
    
    if (locationIds.size === 0) {
      return [];
    }
    
    const locationNames = new Set();
    for (const locationId of locationIds) {
      try {
        const response = await this.sourceClient.request(`
          query GetLocation($id: ID!) {
            location(id: $id) {
              id
              name
            }
          }
        `, {
          variables: { id: locationId }
        });
        
        if (response.data.location?.name) {
          locationNames.add(response.data.location.name);
        }
      } catch (error) {
        console.warn(chalk.yellow(`Warning: Could not fetch location ${locationId}: ${error.message}`));
      }
    }
    
    return [...locationNames];
  }
  
  async fetchExistingBatch(locationNames) {
    const response = await this.targetClient.request(GET_LOCATIONS, {
      variables: { 
        first: 250,
        query: null
      }
    });
    
    const allLocations = response.data.locations.edges.map(e => e.node);
    
    return allLocations.filter(loc => locationNames.includes(loc.name));
  }
  
  async createBatch(locationNames) {
    const created = [];
    const chunks = this.chunk(locationNames, 5);
    
    for (const chunk of chunks) {
      const results = await Promise.all(
        chunk.map(name => this.createLocation(name))
      );
      created.push(...results.filter(Boolean));
    }
    
    return created;
  }
  
  async createLocation(name) {
    try {
      console.log(chalk.gray(`  Creating location: ${name}`));
      
      const response = await this.targetClient.request(CREATE_LOCATION, {
        variables: {
          input: {
            name: name,
            fulfillsOnlineOrders: true,
            address: {
              address1: "123 Commerce St",
              city: "Commerce City",
              provinceCode: "CA",
              countryCode: "US",
              zip: "90001"
            }
          }
        }
      });
      
      if (response.data.locationAdd.userErrors?.length > 0) {
        const errors = response.data.locationAdd.userErrors
          .map(e => e.message)
          .join(', ');
        console.error(chalk.red(`  Failed to create location ${name}: ${errors}`));
        return null;
      }
      
      return response.data.locationAdd.location;
    } catch (error) {
      console.error(chalk.red(`  Failed to create location ${name}: ${error.message}`));
      return null;
    }
  }
}