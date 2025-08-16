import chalk from 'chalk';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import { OutputFormatter } from '../utils/output.js';

const GET_METAOBJECT_DEFINITIONS = `
  query GetMetaobjectDefinitions($first: Int!) {
    metaobjectDefinitions(first: $first) {
      edges {
        node {
          id
          type
          name
          description
        }
      }
    }
  }
`;

const GET_METAOBJECT_BY_ID = `
  query GetMetaobjectById($id: ID!) {
    metaobject(id: $id) {
      id
      type
      handle
      displayName
      updatedAt
      fields {
        key
        value
        type
      }
    }
  }
`;

const GET_METAOBJECTS = `
  query GetMetaobjects($type: String!, $first: Int!, $after: String) {
    metaobjects(type: $type, first: $first, after: $after) {
      edges {
        node {
          id
          handle
          type
          updatedAt
          fields {
            key
            value
            type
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

async function lookupMetaobjectInStore(gid, client, storeName) {
  try {
    const response = await client.request(GET_METAOBJECT_BY_ID, {
      variables: { id: gid }
    });
    
    const metaobject = response.data.metaobject;
    if (metaobject) {
      console.log(chalk.green(`  ✓ Found in ${storeName}: ${metaobject.displayName || metaobject.handle}`));
      console.log(chalk.gray(`    Type: ${metaobject.type}`));
      console.log(chalk.gray(`    Handle: ${metaobject.handle}`));
      console.log(chalk.gray(`    Updated: ${metaobject.updatedAt}`));
      
      if (metaobject.fields && metaobject.fields.length > 0) {
        console.log(chalk.gray(`    Fields (${metaobject.fields.length}):`));
        metaobject.fields.forEach((field, index) => {
          const value = field.value && field.value.length > 100 
            ? field.value.substring(0, 100) + '...' 
            : field.value || '(empty)';
          console.log(chalk.gray(`      ${field.key} (${field.type}): ${value}`));
          
          // Highlight references
          if (field.type && field.type.includes('reference') && field.value) {
            if (field.value.startsWith('gid://shopify/')) {
              console.log(chalk.yellow(`        → References: ${field.value}`));
            } else if (field.value.startsWith('[') && field.value.includes('gid://shopify/')) {
              try {
                const refs = JSON.parse(field.value);
                if (Array.isArray(refs)) {
                  refs.forEach(ref => {
                    console.log(chalk.yellow(`        → References: ${ref}`));
                  });
                }
              } catch {}
            }
          }
        });
      }
    } else {
      console.log(chalk.yellow(`  ⚠ Not found in ${storeName}`));
    }
  } catch (error) {
    console.log(chalk.red(`  ✗ Error querying ${storeName}: ${error.message}`));
  }
}

async function fetchMetaobjectDefinitions(client) {
  try {
    const response = await client.request(GET_METAOBJECT_DEFINITIONS, {
      variables: { first: 250 }
    });
    
    return response.data.metaobjectDefinitions.edges.map(edge => edge.node);
  } catch (error) {
    console.error(chalk.red(`Error fetching metaobject definitions: ${error.message}`));
    throw error;
  }
}

async function fetchMetaobjects(client, type, limit = null) {
  const metaobjects = [];
  let hasNextPage = true;
  let cursor = null;
  
  while (hasNextPage && (!limit || metaobjects.length < limit)) {
    try {
      const pageSize = limit ? Math.min(250, limit - metaobjects.length) : 250;
      const response = await client.request(GET_METAOBJECTS, {
        variables: {
          type,
          first: pageSize,
          after: cursor
        }
      });
      
      if (response.data && response.data.metaobjects) {
        const edges = response.data.metaobjects.edges || [];
        metaobjects.push(...edges.map(edge => edge.node));
        
        hasNextPage = response.data.metaobjects.pageInfo.hasNextPage;
        cursor = response.data.metaobjects.pageInfo.endCursor;
      } else {
        hasNextPage = false;
      }
    } catch (error) {
      console.error(chalk.red(`Error fetching metaobjects of type ${type}: ${error.message}`));
      throw error;
    }
  }
  
  return metaobjects;
}

function displayMetaobject(metaobject, verbose = false) {
  const handle = metaobject.handle || '(no handle)';
  console.log(chalk.cyan(`  ${handle}`));
  console.log(chalk.gray(`    ID: ${metaobject.id}`));
  console.log(chalk.gray(`    Type: ${metaobject.type}`));
  console.log(chalk.gray(`    Updated At: ${metaobject.updatedAt}`));
  
  if (verbose && metaobject.fields && metaobject.fields.length > 0) {
    console.log(chalk.gray(`    Fields:`));
    metaobject.fields.forEach(field => {
      const value = field.value ? 
        (field.value.length > 50 ? field.value.substring(0, 50) + '...' : field.value) : 
        '(null)';
      console.log(chalk.gray(`      ${field.key} (${field.type}): ${value}`));
    });
  }
}

export function registerMetaobjectCommands(program) {
  const metaobjectCmd = program
    .command('metaobject')
    .description('Manage and inspect metaobjects')
    .configureHelp({
      subcommandTerm: (cmd) => cmd.name() + ' ' + cmd.usage()
    })
    .action(() => {
      // When 'metaobjects' is called without subcommand, show help
      metaobjectCmd.outputHelp();
    });
  
  metaobjectCmd
    .command('list')
    .description('List all metaobjects from source store, organized by type')
    .option('-s, --source <store>', 'Source store name or URL')
    .option('-t, --type <type>', 'Filter by metaobject type')
    .option('-l, --limit <number>', 'Limit number of metaobjects per type', parseInt)
    .option('-v, --verbose', 'Show detailed field information')
    .action(async (options) => {
      try {
        // Get shops with defaults
        const { sourceShop } = await getShops(options);
        const sourceClient = createShopifyClient(sourceShop);
        
        OutputFormatter.phaseHeader('Source Store', sourceShop.name);
        
        // First get all metaobject definitions
        console.log(chalk.gray('  Fetching metaobject definitions...'));
        const definitions = await fetchMetaobjectDefinitions(sourceClient);
        
        if (definitions.length === 0) {
          console.log(chalk.yellow('  No metaobject definitions found'));
          return;
        }
        
        // Filter by type if specified
        const typesToFetch = options.type ? 
          definitions.filter(d => d.type === options.type) :
          definitions;
        
        if (typesToFetch.length === 0) {
          console.log(chalk.yellow(`  No metaobject definition found for type: ${options.type}`));
          return;
        }
        
        console.log(chalk.green(`  Found ${typesToFetch.length} metaobject type${typesToFetch.length === 1 ? '' : 's'}\n`));
        
        // Fetch metaobjects for each type
        for (const definition of typesToFetch) {
          console.log(chalk.bold(`\n${definition.name} (${definition.type})`));
          if (definition.description) {
            console.log(chalk.gray(`  ${definition.description}`));
          }
          
          console.log(chalk.gray(`  Fetching metaobjects...`));
          const metaobjects = await fetchMetaobjects(sourceClient, definition.type, options.limit);
          
          if (metaobjects.length === 0) {
            console.log(chalk.yellow(`  No metaobjects found`));
          } else {
            console.log(chalk.green(`  Found ${metaobjects.length} metaobject${metaobjects.length === 1 ? '' : 's'}:\n`));
            
            // Sort by updatedAt (newest first)
            metaobjects.sort((a, b) => {
              const dateA = new Date(a.updatedAt);
              const dateB = new Date(b.updatedAt);
              return dateB - dateA;
            });
            
            metaobjects.forEach(mo => displayMetaobject(mo, options.verbose));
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
  
  metaobjectCmd
    .command('view <gid>')
    .alias('detail')
    .description('View detailed information about a specific metaobject (accepts GID or numeric ID)')
    .option('-s, --source <store>', 'Source store name or URL')
    .option('-t, --target <store>', 'Target store name or URL')
    .option('--source-only', 'Only check source store')
    .option('--target-only', 'Only check target store')
    .action(async (gidOrNumber, options) => {
      try {
        // Convert number to GID if needed
        let gid = gidOrNumber;
        if (/^\d+$/.test(gidOrNumber)) {
          gid = `gid://shopify/Metaobject/${gidOrNumber}`;
          console.log(chalk.gray(`Converting ${gidOrNumber} to GID: ${gid}\n`));
        }
        
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`🔍 Looking up metaobject: ${gid}`));
        console.log(chalk.gray(`Source: ${sourceShop.name} → Target: ${targetShop.name}\n`));
        
        if (!options.targetOnly) {
          console.log(chalk.cyan('📥 Source Store'));
          await lookupMetaobjectInStore(gid, createShopifyClient(sourceShop), 'source');
        }
        
        if (!options.sourceOnly) {
          console.log(chalk.cyan('\n📤 Target Store'));
          await lookupMetaobjectInStore(gid, createShopifyClient(targetShop), 'target');
        }
        
      } catch (error) {
        console.error(chalk.red(`\nError: ${error.message}`));
        if (error.stack && process.env.DEBUG) {
          console.error(chalk.gray(error.stack));
        }
        process.exit(1);
      }
    });
  
  metaobjectCmd
    .command('definitions')
    .description('List metaobject definitions from source and/or target stores')
    .option('-s, --source <store>', 'Source store name or URL')
    .option('-t, --target <store>', 'Target store name or URL')
    .option('--compare', 'Compare definitions between source and target')
    .option('-v, --verbose', 'Show field details')
    .action(async (options) => {
      try {
        const { sourceShop } = await getShops(options);
        const sourceClient = createShopifyClient(sourceShop);
        
        OutputFormatter.phaseHeader('Source Store', sourceShop.name);
        console.log(chalk.gray('  Fetching metaobject definitions...'));
        
        const definitions = await fetchMetaobjectDefinitions(sourceClient);
        
        if (definitions.length === 0) {
          console.log(chalk.yellow('  No metaobject definitions found'));
        } else {
          console.log(chalk.green(`  Found ${definitions.length} metaobject type${definitions.length === 1 ? '' : 's'}:\n`));
          
          definitions.forEach(def => {
            console.log(chalk.cyan(`  ${def.name}`));
            console.log(chalk.gray(`    Type: ${def.type}`));
            if (options.verbose) {
              console.log(chalk.gray(`    ID: ${def.id}`));
              if (def.description) {
                console.log(chalk.gray(`    Description: ${def.description}`));
              }
            }
          });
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