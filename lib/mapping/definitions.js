import chalk from 'chalk';

const GET_METAOBJECT_DEFINITIONS = `
  query GetMetaobjectDefinitions($first: Int!, $after: String) {
    metaobjectDefinitions(first: $first, after: $after) {
      edges {
        node {
          id
          type
          name
          access {
            admin
            storefront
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

export class MetaobjectDefinitionsMapper {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async mapMetaobjectDefinitions(verbose = false) {
    const sourceDefinitions = this.db.getSourceMetaobjectDefinitions();
    
    if (!sourceDefinitions || sourceDefinitions.length === 0) {
      if (verbose) {
        console.log(chalk.gray('    No metaobject definitions to map'));
      }
      return { mapped: 0, notFound: 0 };
    }
    
    process.stdout.write(chalk.cyan(`  Mapping metaobject definitions from target store...`));
    
    // Load all target metaobject definitions
    const targetDefinitions = new Map(); // type -> definition
    let cursor = null;
    let hasNextPage = true;
    let pageCount = 0;
    
    while (hasNextPage) {
      try {
        pageCount++;
        process.stdout.write(chalk.gray(`\r  Loading metaobject definitions from target... (page ${pageCount})`));
        
        const response = await this.targetClient.request(GET_METAOBJECT_DEFINITIONS, {
          variables: {
            first: 250,
            after: cursor
          }
        });
        
        const { edges, pageInfo } = response.data.metaobjectDefinitions;
        
        for (const edge of edges) {
          const def = edge.node;
          targetDefinitions.set(def.type, def);
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        process.stdout.write('\r' + ' '.repeat(80) + '\r');
        console.log(chalk.yellow(`  Warning: Could not load metaobject definitions: ${error.message}`));
        break;
      }
    }
    
    // Clear loading message
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    
    // Map each source definition to target
    let mappedCount = 0;
    let createdCount = 0;
    let updatedCount = 0;
    let notFoundCount = 0;
    
    for (const sourceDef of sourceDefinitions) {
      const targetDef = targetDefinitions.get(sourceDef.type);
      
      if (targetDef) {
        // Store the mapping using metaobject_definition as resource type
        const result = this.db.setIdMap(
          'metaobject_definition',
          sourceDef.type, // Use type as source ID since it's unique
          targetDef.id,
          null, // No handle for definitions
          sourceDef.type // Use type as aux_key for lookups
        );
        
        if (result === 'created') {
          createdCount++;
        } else {
          updatedCount++;
        }
        
        mappedCount++;
        
        if (verbose) {
          console.log(chalk.gray(`    ${result === 'created' ? 'Created mapping' : 'Updated mapping'}: ${sourceDef.type} (${sourceDef.name}) -> ${targetDef.id}`));
        }
      } else {
        notFoundCount++;
        if (verbose) {
          console.log(chalk.yellow(`    Not found: ${sourceDef.type} (${sourceDef.name})`));
        }
      }
    }
    
    // Clear the "Mapping..." line and replace with the result
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    console.log(chalk.green(`  ✓ Mapped ${mappedCount} metaobject definitions (${createdCount} created, ${updatedCount} updated)`));
    if (notFoundCount > 0) {
      console.log(chalk.yellow(`    Not found in target: ${notFoundCount}`));
    }
    
    return {
      mapped: mappedCount,
      notFound: notFoundCount
    };
  }
}