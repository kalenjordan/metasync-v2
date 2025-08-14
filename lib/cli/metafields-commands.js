import chalk from 'chalk';
import Table from 'cli-table3';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { OutputFormatter } from '../utils/output.js';

const GET_METAFIELD_DEFINITIONS = `
  query GetMetafieldDefinitions($ownerType: MetafieldOwnerType!, $first: Int!, $after: String) {
    metafieldDefinitions(ownerType: $ownerType, first: $first, after: $after) {
      edges {
        node {
          id
          name
          namespace
          key
          type {
            name
            category
          }
          description
          ownerType
          validations {
            name
            type
            value
          }
          visibleToStorefrontApi
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

async function fetchMetafieldDefinitions(client) {
  const definitions = [];
  
  // List of all owner types to fetch
  const ownerTypes = [
    'ARTICLE', 'BLOG', 'COLLECTION', 'CUSTOMER', 'DISCOUNT', 
    'DRAFTORDER', 'LOCATION', 'MARKET', 'ORDER', 'PAGE', 
    'PRODUCT', 'PRODUCTVARIANT', 'SHOP'
  ];
  
  for (const ownerType of ownerTypes) {
    let hasNextPage = true;
    let cursor = null;
    
    while (hasNextPage) {
      try {
        const response = await client.request(GET_METAFIELD_DEFINITIONS, {
          variables: {
            ownerType,
            first: 250,
            after: cursor
          }
        });
        
        if (response.data && response.data.metafieldDefinitions) {
          const edges = response.data.metafieldDefinitions.edges || [];
          definitions.push(...edges.map(edge => edge.node));
          
          hasNextPage = response.data.metafieldDefinitions.pageInfo.hasNextPage;
          cursor = response.data.metafieldDefinitions.pageInfo.endCursor;
        } else {
          hasNextPage = false;
        }
      } catch (error) {
        // Silently skip if this owner type is not available
        break;
      }
    }
  }
  
  return definitions;
}

function displayMetafieldTable(definitions) {
  if (definitions.length === 0) {
    console.log(chalk.yellow('  No metafield definitions found'));
    return;
  }
  
  // Group by owner type
  const byOwner = {};
  definitions.forEach(def => {
    if (!byOwner[def.ownerType]) {
      byOwner[def.ownerType] = [];
    }
    byOwner[def.ownerType].push(def);
  });
  
  console.log(chalk.green(`  Found ${definitions.length} metafield definition${definitions.length === 1 ? '' : 's'}:`));
  
  // Display each owner type group as a table
  Object.keys(byOwner).sort().forEach(ownerType => {
    console.log('');
    console.log(chalk.bold(`  ${ownerType} (${byOwner[ownerType].length})`));
    
    const table = new Table({
      head: [
        chalk.gray('Name'),
        chalk.gray('Namespace.Key'),
        chalk.gray('Type')
      ],
      colWidths: [35, 40, 25],
      style: { 
        head: [],
        border: [],
        'padding-left': 1,
        'padding-right': 0
      },
      chars: {
        'top': '─', 'top-mid': '┬', 'top-left': '┌', 'top-right': '┐',
        'bottom': '─', 'bottom-mid': '┴', 'bottom-left': '└', 'bottom-right': '┘',
        'left': '│', 'left-mid': '├', 'mid': '─', 'mid-mid': '┼',
        'right': '│', 'right-mid': '┤', 'middle': '│'
      }
    });
    
    // Add rows sorted by namespace.key
    byOwner[ownerType]
      .sort((a, b) => `${a.namespace}.${a.key}`.localeCompare(`${b.namespace}.${b.key}`))
      .forEach(def => {
        table.push([
          chalk.cyan(def.name || '—'),
          chalk.white(`${def.namespace}.${def.key}`),
          chalk.gray(def.type.name)
        ]);
      });
    
    // Indent the table
    const tableString = table.toString();
    console.log(tableString.split('\n').map(line => '  ' + line).join('\n'));
  });
}

export function registerMetafieldsCommands(program) {
  const metafieldsCmd = program
    .command('metafields')
    .description('Manage and inspect metafields');
  
  metafieldsCmd
    .command('definitions')
    .description('List metafield definitions from source and target stores')
    .option('-s, --source <store>', 'Source store name or URL')
    .option('-t, --target <store>', 'Target store name or URL')
    .option('--source-only', 'Show only source definitions')
    .option('--target-only', 'Show only target definitions')
    .option('--compare', 'Show comparison summary after listing')
    .option('--owner <type>', 'Filter by owner type (e.g., PRODUCT, COLLECTION)')
    .action(async (options) => {
      try {
        // Get shops with defaults
        const { sourceShop, targetShop } = await getShops(options);
        
        // Default to showing both unless explicitly limited
        const showSource = !options.targetOnly;
        const showTarget = !options.sourceOnly;
        
        let sourceDefinitions = [];
        let targetDefinitions = [];
        
        // Fetch from source
        if (showSource) {
          const sourceClient = createShopifyClient(sourceShop);
          
          OutputFormatter.phaseHeader('Source Store', sourceShop.name);
          console.log(chalk.gray('  Fetching metafield definitions...'));
          
          sourceDefinitions = await fetchMetafieldDefinitions(sourceClient);
          
          // Filter by owner if specified
          if (options.owner) {
            sourceDefinitions = sourceDefinitions.filter(d => 
              d.ownerType === options.owner.toUpperCase()
            );
          }
          
          displayMetafieldTable(sourceDefinitions);
        }
        
        // Fetch from target
        if (showTarget) {
          const targetClient = createShopifyClient(targetShop);
          
          if (showSource) console.log(''); // Add blank line
          OutputFormatter.phaseHeader('Target Store', targetShop.name);
          console.log(chalk.gray('  Fetching metafield definitions...'));
          
          targetDefinitions = await fetchMetafieldDefinitions(targetClient);
          
          // Filter by owner if specified
          if (options.owner) {
            targetDefinitions = targetDefinitions.filter(d => 
              d.ownerType === options.owner.toUpperCase()
            );
          }
          
          displayMetafieldTable(targetDefinitions);
        }
        
        // Compare if requested
        if (options.compare && sourceDefinitions.length > 0 && targetDefinitions.length > 0) {
          console.log(''); // Add blank line
          OutputFormatter.phaseHeader('Comparison', 'Source vs Target');
          
          const sourceKeys = new Set(sourceDefinitions.map(d => `${d.namespace}.${d.key}`));
          const targetKeys = new Set(targetDefinitions.map(d => `${d.namespace}.${d.key}`));
          
          const inBoth = [...sourceKeys].filter(key => targetKeys.has(key));
          const sourceOnly = [...sourceKeys].filter(key => !targetKeys.has(key));
          const targetOnly = [...targetKeys].filter(key => !sourceKeys.has(key));
          
          if (inBoth.length > 0) {
            console.log(chalk.green(`\n  Definitions in both stores (${inBoth.length}):`));
            inBoth.sort().forEach(key => console.log(`    • ${key}`));
          }
          
          if (sourceOnly.length > 0) {
            console.log(chalk.yellow(`\n  Only in source (${sourceOnly.length}):`));
            sourceOnly.sort().forEach(key => console.log(`    • ${key}`));
          }
          
          if (targetOnly.length > 0) {
            console.log(chalk.blue(`\n  Only in target (${targetOnly.length}):`));
            targetOnly.sort().forEach(key => console.log(`    • ${key}`));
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