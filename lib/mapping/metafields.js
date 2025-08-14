import chalk from 'chalk';

const GET_METAFIELD_DEFINITIONS = `
  query GetMetafieldDefinitions($namespace: String!, $ownerType: MetafieldOwnerType!, $first: Int!) {
    metafieldDefinitions(namespace: $namespace, ownerType: $ownerType, first: $first) {
      edges {
        node {
          id
          namespace
          key
          name
          pinnedPosition
        }
      }
    }
  }
`;

export class MetafieldDefinitionsMapper {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async mapMetafieldDefinitions(verbose = false) {
    const definitions = this.db.getSourceMetafieldDefinitions();
    
    if (!definitions || definitions.length === 0) {
      if (verbose) {
        console.log(chalk.gray('  No metafield definitions to map'));
      }
      return { mapped: 0, notFound: 0 };
    }
    
    if (verbose) {
      console.log(chalk.cyan(`  Mapping metafield definitions from target store...`));
    }
    
    // Group definitions by namespace and owner type for efficient checking
    const definitionGroups = {};
    for (const def of definitions) {
      const groupKey = `${def.namespace}_${def.ownerType}`;
      if (!definitionGroups[groupKey]) {
        definitionGroups[groupKey] = [];
      }
      definitionGroups[groupKey].push(def);
    }
    
    // Track counts
    let mappedCount = 0;
    let createdCount = 0;
    let updatedCount = 0;
    let notFoundCount = 0;
    let pinnedCount = 0;
    
    // Check existing definitions for each namespace/owner type combination
    const existingDefinitions = new Map(); // Map of key -> definition details
    
    if (verbose) {
      process.stdout.write(chalk.gray('  Loading existing definitions from target...'));
    }
    
    for (const groupKey in definitionGroups) {
      const [namespace, ownerType] = groupKey.split('_');
      try {
        const response = await this.targetClient.request(GET_METAFIELD_DEFINITIONS, {
          variables: {
            namespace: namespace,
            ownerType: ownerType,
            first: 250
          }
        });
        
        for (const edge of response.data.metafieldDefinitions.edges) {
          const def = edge.node;
          const key = `${def.namespace}.${def.key}_${ownerType}`;
          existingDefinitions.set(key, def);
          
          // Count currently pinned definitions
          if (def.pinnedPosition !== null && def.pinnedPosition !== undefined) {
            pinnedCount++;
          }
        }
      } catch (error) {
        if (verbose) {
          console.log(chalk.gray(`    Could not query existing definitions for ${namespace} (${ownerType})`));
        }
      }
    }
    
    // Clear loading message if we showed it
    if (verbose) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
    
    // Map each definition
    for (const definition of definitions) {
      const defKey = `${definition.namespace}.${definition.key}_${definition.ownerType}`;
      const existingDef = existingDefinitions.get(defKey);
      
      if (existingDef) {
        // Store the mapping
        const result = this.db.setMetafieldDefinitionMapping(
          definition.namespace,
          definition.key,
          definition.ownerType,
          existingDef.id,
          existingDef.pinnedPosition
        );
        
        if (result === 'created') {
          createdCount++;
        } else {
          updatedCount++;
        }
        
        mappedCount++;
        
        if (verbose) {
          console.log(chalk.gray(`    ${result === 'created' ? 'Created mapping' : 'Updated mapping'}: ${definition.namespace}.${definition.key} -> ${existingDef.id}`));
        }
      } else {
        notFoundCount++;
        if (verbose) {
          console.log(chalk.yellow(`    Not found: ${definition.namespace}.${definition.key}`));
        }
      }
    }
    
    // Clear the "Mapping..." line and replace with the result (only if we showed it)
    if (verbose) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
    console.log(chalk.green(`  ✓ Mapped ${mappedCount} metafield definitions (${createdCount} created, ${updatedCount} updated)`));
    
    return {
      mapped: mappedCount,
      notFound: notFoundCount,
      pinnedCount: pinnedCount
    };
  }
}