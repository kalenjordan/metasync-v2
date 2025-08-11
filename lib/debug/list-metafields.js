import chalk from 'chalk';

const GET_METAFIELD_DEFINITIONS_BY_OWNER = `
  query GetMetafieldDefinitionsByOwner($ownerType: MetafieldOwnerType!, $cursor: String) {
    metafieldDefinitions(ownerType: $ownerType, first: 250, after: $cursor) {
      edges {
        node {
          id
          namespace
          key
          name
          ownerType
          type {
            name
          }
          pinnedPosition
          validations {
            name
            value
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

export class MetafieldDefinitionsList {
  constructor(targetClient) {
    this.targetClient = targetClient;
  }
  
  async listAllMetafieldDefinitions() {
    console.log(chalk.cyan('\nFetching all metafield definitions from target store...\n'));
    
    const allDefinitions = [];
    
    // List of all possible owner types in Shopify
    const ownerTypes = [
      'ARTICLE',
      'BLOG',
      'COLLECTION',
      'CUSTOMER',
      'DISCOUNT',
      'DRAFTORDER',
      'LOCATION',
      'MARKET',
      'ORDER',
      'PAGE',
      'PRODUCT',
      'PRODUCTVARIANT',
      'SHOP'
    ];
    
    // Fetch definitions for each owner type
    for (const ownerType of ownerTypes) {
      let cursor = null;
      let hasNextPage = true;
      
      while (hasNextPage) {
        try {
          const response = await this.targetClient.request(GET_METAFIELD_DEFINITIONS_BY_OWNER, {
            variables: { ownerType, cursor }
          });
          
          const { edges, pageInfo } = response.data.metafieldDefinitions;
          
          for (const edge of edges) {
            // Add ownerType to the node data since it might not be included
            allDefinitions.push({
              ...edge.node,
              ownerType: ownerType
            });
          }
          
          hasNextPage = pageInfo.hasNextPage;
          cursor = pageInfo.endCursor;
          
        } catch (error) {
          // Some owner types might not be available or have no definitions
          if (!error.message.includes('Invalid value')) {
            console.error(chalk.yellow(`Note: Could not fetch ${ownerType} definitions: ${error.message}`));
          }
          break;
        }
      }
    }
    
    // Group by owner type for better readability
    const groupedByOwner = {};
    for (const def of allDefinitions) {
      if (!groupedByOwner[def.ownerType]) {
        groupedByOwner[def.ownerType] = [];
      }
      groupedByOwner[def.ownerType].push(def);
    }
    
    // Display the definitions
    console.log(chalk.green(`Found ${allDefinitions.length} metafield definitions:\n`));
    
    for (const [ownerType, definitions] of Object.entries(groupedByOwner)) {
      console.log(chalk.blue(`\n${ownerType} (${definitions.length} definitions):`));
      console.log(chalk.gray('─'.repeat(60)));
      
      // Sort by namespace and key for easier reading
      definitions.sort((a, b) => {
        const aKey = `${a.namespace}.${a.key}`;
        const bKey = `${b.namespace}.${b.key}`;
        return aKey.localeCompare(bKey);
      });
      
      for (const def of definitions) {
        console.log(chalk.cyan(`  ${def.namespace}.${def.key}`));
        console.log(chalk.gray(`    Name: ${def.name || '(no name)'}`));
        console.log(chalk.gray(`    Type: ${def.type.name}`));
        console.log(chalk.gray(`    ID: ${def.id}`));
        
        if (def.pinnedPosition !== null) {
          console.log(chalk.yellow(`    Pinned: Position ${def.pinnedPosition}`));
        }
        
        if (def.validations && def.validations.length > 0) {
          console.log(chalk.gray(`    Validations:`));
          for (const validation of def.validations) {
            console.log(chalk.gray(`      - ${validation.name}: ${validation.value}`));
          }
        }
        
        console.log('');
      }
    }
    
    // Summary
    console.log(chalk.green('\nSummary:'));
    console.log(chalk.gray('─'.repeat(40)));
    for (const [ownerType, definitions] of Object.entries(groupedByOwner)) {
      console.log(chalk.green(`  ${ownerType}: ${definitions.length} definitions`));
    }
    
    // Check for duplicates
    const keyMap = new Map();
    for (const def of allDefinitions) {
      const key = `${def.namespace}.${def.key}_${def.ownerType}`;
      if (keyMap.has(key)) {
        console.log(chalk.red(`\nWarning: Duplicate found for ${key}`));
        console.log(chalk.red(`  ID 1: ${keyMap.get(key)}`));
        console.log(chalk.red(`  ID 2: ${def.id}`));
      } else {
        keyMap.set(key, def.id);
      }
    }
    
    return allDefinitions;
  }
  
  async findMetafieldDefinition(namespace, key, ownerType) {
    console.log(chalk.cyan(`\nSearching for metafield: ${namespace}.${key} (${ownerType})...\n`));
    
    // Query directly for the specific owner type
    let cursor = null;
    let hasNextPage = true;
    const matches = [];
    
    while (hasNextPage) {
      try {
        const response = await this.targetClient.request(GET_METAFIELD_DEFINITIONS_BY_OWNER, {
          variables: { ownerType, cursor }
        });
        
        const { edges, pageInfo } = response.data.metafieldDefinitions;
        
        for (const edge of edges) {
          const def = edge.node;
          if (def.namespace === namespace && def.key === key) {
            matches.push({
              ...def,
              ownerType: ownerType
            });
          }
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
        
      } catch (error) {
        console.error(chalk.red(`Error fetching definitions: ${error.message}`));
        break;
      }
    }
    
    if (matches.length === 0) {
      console.log(chalk.yellow(`No match found for ${namespace}.${key} (${ownerType})`));
      
      // Also check if it exists with a different key or namespace
      console.log(chalk.cyan('\nChecking for similar definitions...'));
      
      cursor = null;
      hasNextPage = true;
      const similarDefs = [];
      
      while (hasNextPage) {
        try {
          const response = await this.targetClient.request(GET_METAFIELD_DEFINITIONS_BY_OWNER, {
            variables: { ownerType, cursor }
          });
          
          const { edges, pageInfo } = response.data.metafieldDefinitions;
          
          for (const edge of edges) {
            const def = edge.node;
            if (def.namespace === namespace || def.key === key) {
              similarDefs.push(def);
            }
          }
          
          hasNextPage = pageInfo.hasNextPage;
          cursor = pageInfo.endCursor;
          
        } catch (error) {
          break;
        }
      }
      
      if (similarDefs.length > 0) {
        console.log(chalk.yellow(`Found ${similarDefs.length} similar definition(s) with matching namespace or key:`));
        for (const def of similarDefs) {
          console.log(chalk.gray(`  - ${def.namespace}.${def.key} (${def.type.name})`));
        }
      }
    } else {
      console.log(chalk.green(`Found ${matches.length} match(es):`));
      for (const match of matches) {
        console.log(chalk.cyan(`\n  ${match.namespace}.${match.key}`));
        console.log(chalk.gray(`    Name: ${match.name || '(no name)'}`));
        console.log(chalk.gray(`    Type: ${match.type.name}`));
        console.log(chalk.gray(`    Owner: ${match.ownerType}`));
        console.log(chalk.gray(`    ID: ${match.id}`));
        
        if (match.pinnedPosition !== null) {
          console.log(chalk.yellow(`    Pinned: Position ${match.pinnedPosition}`));
        }
        
        if (match.validations && match.validations.length > 0) {
          console.log(chalk.gray(`    Validations:`));
          for (const validation of match.validations) {
            console.log(chalk.gray(`      - ${validation.name}: ${validation.value}`));
          }
        }
      }
    }
    
    return matches;
  }
}