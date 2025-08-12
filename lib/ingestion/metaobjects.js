import chalk from 'chalk';
import { ReferenceExtractor } from './reference-extractor.js';

const GET_METAOBJECTS_QUERY = `
  query GetMetaobjects($first: Int!, $after: String, $type: String!) {
    metaobjects(first: $first, after: $after, type: $type) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          handle
          type
          updatedAt
          fields {
            key
            type
            value
          }
        }
      }
    }
  }
`;

const GET_METAOBJECT_DEFINITIONS = `
  query GetMetaobjectDefinitions {
    metaobjectDefinitions(first: 250) {
      edges {
        node {
          type
          name
          fieldDefinitions {
            key
            name
            type {
              name
            }
          }
        }
      }
    }
  }
`;

export class MetaobjectsIngestion {
  constructor(sourceClient, database) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingest(verbose = false, limit = null) {
    console.log(chalk.cyan('  Ingesting metaobjects from source...'));
    
    // First get all metaobject definitions
    let definitions = [];
    try {
      const defsResponse = await this.sourceClient.request(GET_METAOBJECT_DEFINITIONS, {});
      definitions = defsResponse.data.metaobjectDefinitions.edges.map(e => e.node);
      
      // Deduplicate by type to avoid processing the same type multiple times
      const seenTypes = new Set();
      const uniqueDefinitions = [];
      for (const def of definitions) {
        if (!seenTypes.has(def.type)) {
          seenTypes.add(def.type);
          uniqueDefinitions.push(def);
        } else if (verbose) {
          console.log(chalk.yellow(`  Warning: Duplicate type ${def.type} (${def.name}) - skipping`));
        }
      }
      definitions = uniqueDefinitions;
      console.log(chalk.gray(`  Found ${definitions.length} metaobject types`));
      
    } catch (error) {
      console.error(chalk.red(`Error fetching metaobject definitions: ${error.message}`));
      return 0;
    }
    
    let totalIngested = 0;
    const processedTypes = new Set();
    
    // Ingest metaobjects for each type
    for (let i = 0; i < definitions.length; i++) {
      const definition = definitions[i];
      
      // Skip if we've already processed this type (safety check)
      if (processedTypes.has(definition.type)) {
        console.log(chalk.yellow(`  Skipping already processed type: ${definition.type}`));
        continue;
      }
      processedTypes.add(definition.type);
      
      if (!verbose) {
        // Clear line and write initial status
        process.stdout.write('\r' + ' '.repeat(100) + '\r');
        process.stdout.write(chalk.gray(`  [${i + 1}/${definitions.length}] Ingesting ${definition.name} (${definition.type})...`));
      } else {
        console.log(chalk.gray(`  [${i + 1}/${definitions.length}] Ingesting ${definition.name} (${definition.type})...`));
      }
      
      let hasMore = true;
      let endCursor = null;
      let typeCount = 0;
      let emptyPages = 0;
      const maxEmptyPages = 3;
      const maxPages = 50; // Safety limit
      let pageCount = 0;
      
      while (hasMore && (!limit || totalIngested < limit) && pageCount < maxPages) {
        pageCount++;
        const pageSize = limit ? Math.min(100, limit - totalIngested) : 100;
        
        if (!verbose && typeCount > 0 && typeCount % 100 === 0) {
          // Clear the line first
          process.stdout.write('\r' + ' '.repeat(100) + '\r');
          process.stdout.write(chalk.gray(`  [${i + 1}/${definitions.length}] Ingesting ${definition.name}: ${typeCount} items...`));
        }
        
        try {
          const response = await this.sourceClient.request(GET_METAOBJECTS_QUERY, {
            variables: {
              first: pageSize,
              after: endCursor,
              type: definition.type
            }
          });
          
          const { edges, pageInfo } = response.data.metaobjects;
          
          if (edges.length === 0) {
            emptyPages++;
            if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
              hasMore = false;
              break;
            }
            // Continue to next page even if empty
            endCursor = pageInfo.endCursor;
            continue;
          }
          
          emptyPages = 0; // Reset empty page counter
          
          for (const edge of edges) {
            const metaobject = edge.node;
            
            // Verify we're getting the right type
            if (metaobject.type !== definition.type) {
              console.error(chalk.red(`\n    ERROR: Expected type ${definition.type} but got ${metaobject.type}`));
              console.error(chalk.red(`    Metaobject: ${JSON.stringify(metaobject).substring(0, 200)}`));
            }
            
            this.db.upsertSourceMetaobject(metaobject);
            
            // Extract and store references
            if (metaobject.fields) {
              const references = this.referenceExtractor.extractFromMetaobjectFields(metaobject, metaobject.fields);
              if (references.length > 0) {
                const { fileCount, otherCount } = await this.referenceExtractor.storeReferences(references);
                if (verbose && (fileCount > 0 || otherCount > 0)) {
                  console.log(chalk.gray(`      Found ${fileCount} file refs, ${otherCount} other refs`));
                }
              }
            }
            
            if (verbose) {
              console.log(chalk.gray(`    Ingested: ${metaobject.handle || metaobject.id}`));
            }
            
            typeCount++;
            totalIngested++;
            
            if (limit && totalIngested >= limit) {
              hasMore = false;
              break;
            }
          }
          
          endCursor = pageInfo.endCursor;
          hasMore = pageInfo.hasNextPage;
          
        } catch (error) {
          console.error(chalk.red(`    Error ingesting ${definition.type}: ${error.message}`));
          break;
        }
      }
      
      if (!verbose) {
        // Clear the progress line
        process.stdout.write('\r' + ' '.repeat(100) + '\r');
      }
      
      if (typeCount > 0) {
        console.log(chalk.green(`  ✓ [${i + 1}/${definitions.length}] ${typeCount} ${definition.name} metaobjects`));
      } else {
        console.log(chalk.green(`  ✓ [${i + 1}/${definitions.length}] 0 ${definition.name} metaobjects found`));
      }
      
      if (limit && totalIngested >= limit) {
        console.log(chalk.yellow(`  Reached limit of ${limit} metaobjects`));
        break;
      }
    }
    
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} total metaobjects`));
    return totalIngested;
  }
}