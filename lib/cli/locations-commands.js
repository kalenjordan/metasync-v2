import chalk from 'chalk';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { OutputFormatter } from '../utils/output.js';

const GET_LOCATIONS = `
  query GetLocations($first: Int!, $after: String) {
    locations(first: $first, after: $after) {
      edges {
        node {
          id
          name
          isActive
          shipsInventory
          fulfillsOnlineOrders
          hasActiveInventory
          address {
            address1
            address2
            city
            province
            zip
            country
            countryCode
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

async function fetchAllLocations(client, storeName) {
  const locations = [];
  let hasNextPage = true;
  let cursor = null;
  
  while (hasNextPage) {
    try {
      const response = await client.request(GET_LOCATIONS, {
        variables: {
          first: 250,
          after: cursor
        }
      });
      
      if (response.data && response.data.locations) {
        const edges = response.data.locations.edges || [];
        locations.push(...edges.map(edge => edge.node));
        
        hasNextPage = response.data.locations.pageInfo.hasNextPage;
        cursor = response.data.locations.pageInfo.endCursor;
      } else {
        hasNextPage = false;
      }
    } catch (error) {
      console.error(chalk.red(`Error fetching locations: ${error.message}`));
      throw error;
    }
  }
  
  return locations;
}

function displayLocation(location, indent = '  ') {
  console.log(chalk.cyan(`${indent}${location.name}`));
  console.log(chalk.gray(`${indent}  ID: ${location.id}`));
  console.log(chalk.gray(`${indent}  Active: ${location.isActive ? 'Yes' : 'No'}`));
  console.log(chalk.gray(`${indent}  Ships Inventory: ${location.shipsInventory ? 'Yes' : 'No'}`));
  console.log(chalk.gray(`${indent}  Fulfills Online Orders: ${location.fulfillsOnlineOrders ? 'Yes' : 'No'}`));
  console.log(chalk.gray(`${indent}  Has Active Inventory: ${location.hasActiveInventory ? 'Yes' : 'No'}`));
  
  if (location.address) {
    const addr = location.address;
    const addressParts = [
      addr.address1,
      addr.address2,
      addr.city,
      addr.province,
      addr.zip,
      addr.country
    ].filter(Boolean).join(', ');
    
    if (addressParts) {
      console.log(chalk.gray(`${indent}  Address: ${addressParts}`));
    }
  }
}

export function registerLocationsCommands(program) {
  const locationsCmd = program
    .command('locations')
    .description('Manage and inspect locations');
  
  locationsCmd
    .command('list')
    .description('List locations from source and/or target stores')
    .option('--source <store>', 'Source store name or URL')
    .option('--target <store>', 'Target store name or URL')
    .option('--both', 'Show both source and target (requires both --source and --target)')
    .option('--compare', 'Compare locations between source and target')
    .action(async (options) => {
      try {
        
        // Validate options
        if (!options.source && !options.target) {
          console.error(chalk.red('Error: Must specify --source, --target, or both'));
          process.exit(1);
        }
        
        if ((options.both || options.compare) && (!options.source || !options.target)) {
          console.error(chalk.red('Error: --both and --compare require both --source and --target'));
          process.exit(1);
        }
        
        // Fetch from source
        let sourceLocations = [];
        let sourceShop = null;
        if (options.source) {
          const shops = await getShops({ source: options.source });
          sourceShop = shops.sourceShop;
          const sourceClient = createShopifyClient(sourceShop);
          
          OutputFormatter.phaseHeader('Source Store', sourceShop.name);
          console.log(chalk.gray('  Fetching locations...'));
          
          sourceLocations = await fetchAllLocations(sourceClient, sourceShop.name);
          
          if (sourceLocations.length === 0) {
            console.log(chalk.yellow('  No locations found'));
          } else {
            console.log(chalk.green(`  Found ${sourceLocations.length} location${sourceLocations.length === 1 ? '' : 's'}:\n`));
            sourceLocations.forEach(loc => displayLocation(loc));
          }
        }
        
        // Fetch from target
        let targetLocations = [];
        let targetShop = null;
        if (options.target && (!options.source || options.both || options.compare)) {
          const shops = await getShops({ target: options.target });
          targetShop = shops.targetShop;
          const targetClient = createShopifyClient(targetShop);
          
          console.log(''); // Add blank line
          OutputFormatter.phaseHeader('Target Store', targetShop.name);
          console.log(chalk.gray('  Fetching locations...'));
          
          targetLocations = await fetchAllLocations(targetClient, targetShop.name);
          
          if (targetLocations.length === 0) {
            console.log(chalk.yellow('  No locations found'));
          } else {
            console.log(chalk.green(`  Found ${targetLocations.length} location${targetLocations.length === 1 ? '' : 's'}:\n`));
            targetLocations.forEach(loc => displayLocation(loc));
          }
        }
        
        // Compare if requested
        if (options.compare && sourceLocations.length > 0 && targetLocations.length > 0) {
          console.log(''); // Add blank line
          OutputFormatter.phaseHeader('Comparison', 'Source vs Target');
          
          const sourceNames = new Set(sourceLocations.map(l => l.name));
          const targetNames = new Set(targetLocations.map(l => l.name));
          
          const inBoth = [...sourceNames].filter(name => targetNames.has(name));
          const sourceOnly = [...sourceNames].filter(name => !targetNames.has(name));
          const targetOnly = [...targetNames].filter(name => !sourceNames.has(name));
          
          if (inBoth.length > 0) {
            console.log(chalk.green(`\n  Locations in both stores (${inBoth.length}):`));
            inBoth.forEach(name => console.log(`    • ${name}`));
          }
          
          if (sourceOnly.length > 0) {
            console.log(chalk.yellow(`\n  Only in source (${sourceOnly.length}):`));
            sourceOnly.forEach(name => console.log(`    • ${name}`));
          }
          
          if (targetOnly.length > 0) {
            console.log(chalk.blue(`\n  Only in target (${targetOnly.length}):`));
            targetOnly.forEach(name => console.log(`    • ${name}`));
          }
        }
        
      } catch (error) {
        console.error(chalk.red(`\nError: ${error.message}`));
        if (error.stack && process.env.DEBUG) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
  
  locationsCmd
    .command('fetch <store>')
    .description('Fetch and display locations from a specific store')
    .option('--json', 'Output as JSON')
    .action(async (store, options) => {
      try {
        const shops = await getShops({ source: store });
        const shop = shops.sourceShop;
        
        if (!shop) {
          console.error(chalk.red(`Shop '${store}' not found`));
          process.exit(1);
        }
        
        if (!shop.domain) {
          console.error(chalk.red(`Shop '${store}' missing domain configuration`));
          console.error('Shop config:', shop);
          process.exit(1);
        }
        
        const client = createShopifyClient(shop);
        
        console.log(chalk.cyan(`Fetching locations from ${shop.name}...\n`));
        
        const locations = await fetchAllLocations(client, store);
        
        if (options.json) {
          console.log(JSON.stringify(locations, null, 2));
        } else {
          if (locations.length === 0) {
            console.log(chalk.yellow('No locations found'));
          } else {
            console.log(chalk.green(`Found ${locations.length} location${locations.length === 1 ? '' : 's'}:\n`));
            locations.forEach(loc => displayLocation(loc));
          }
        }
        
      } catch (error) {
        console.error(chalk.red(`\nError: ${error.message}`));
        if (error.stack && process.env.DEBUG) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
}