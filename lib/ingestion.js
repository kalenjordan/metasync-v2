import chalk from 'chalk';
import { ReferenceExtractor } from './ingestion/reference-extractor.js';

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

const GET_COLLECTIONS_QUERY = `
  query GetCollections($first: Int!, $after: String, $query: String) {
    collections(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          title
          handle
          descriptionHtml
          updatedAt
          image {
            originalSrc
            altText
          }
          ruleSet {
            appliedDisjunctively
            rules {
              column
              condition
              relation
            }
          }
          metafields(first: 100) {
            edges {
              node {
                namespace
                key
                type
                value
                updatedAt
              }
            }
          }
          products(first: 1) {
            edges {
              node {
                id
              }
            }
          }
        }
      }
    }
  }
`;

const GET_PRODUCTS_WITH_METAFIELDS = `
  query GetProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          title
          handle
          descriptionHtml
          vendor
          productType
          tags
          status
          updatedAt
          options {
            name
            position
            values
          }
          variants(first: 10) {
            edges {
              node {
                id
                title
                sku
                barcode
                price
                compareAtPrice
                taxable
                position
                selectedOptions {
                  name
                  value
                }
                inventoryItem {
                  id
                  inventoryLevels(first: 2) {
                    edges {
                      node {
                        id
                        quantities(names: ["available"]) {
                          name
                          quantity
                        }
                        location {
                          id
                          name
                        }
                      }
                    }
                  }
                }
              }
            }
          }
          images(first: 5) {
            edges {
              node {
                id
                altText
                originalSrc
              }
            }
          }
          metafields(first: 20) {
            edges {
              node {
                namespace
                key
                type
                value
                updatedAt
              }
            }
          }
          seo {
            title
            description
          }
        }
      }
    }
  }
`;

export class DataIngestion {
  constructor(sourceClient, database) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingestMetaobjects(verbose = false, limit = null) {
    console.log(chalk.cyan('Ingesting metaobjects from source...'));
    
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
        process.stdout.write(chalk.gray(`\r  [${i + 1}/${definitions.length}] Ingesting ${definition.name} (${definition.type})...`));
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
          process.stdout.write(chalk.gray(`\r  [${i + 1}/${definitions.length}] Ingesting ${definition.name}: ${typeCount} items...`));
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
        process.stdout.write('\r' + ' '.repeat(80) + '\r');
      }
      
      if (typeCount > 0) {
        console.log(chalk.green(`  ✓ [${i + 1}/${definitions.length}] ${typeCount} ${definition.name} metaobjects`));
      } else {
        console.log(chalk.gray(`  [${i + 1}/${definitions.length}] No ${definition.name} metaobjects found`));
      }
      
      if (limit && totalIngested >= limit) {
        console.log(chalk.yellow(`  Reached limit of ${limit} metaobjects`));
        break;
      }
    }
    
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} total metaobjects`));
    return totalIngested;
  }
  
  async ingestCollections(verbose = false, limit = null) {
    const cursor = this.db.getCursor('collections');
    let syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    let endCursor = cursor?.last_end_cursor;
    
    console.log(chalk.cyan('Ingesting collections from source...'));
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
      
      // Try to get a count of remaining collections
      try {
        const countQuery = `
          query CountCollections($query: String!) {
            collectionsCount(query: $query) {
              count
            }
          }
        `;
        const countResponse = await this.sourceClient.request(countQuery, {
          variables: { query: `updated_at:>'${syncedThrough}'` }
        });
        const remainingCount = countResponse.data.collectionsCount.count;
        if (remainingCount > 0) {
          console.log(chalk.gray(`  Approximately ${remainingCount} collections to ingest`));
        }
      } catch (e) {
        // Count query failed, continue without it
      }
    }
    
    let totalIngested = 0;
    let hasMore = true;
    let pageNumber = 0;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    
    while (hasMore && (!limit || totalIngested < limit)) {
      const query = `updated_at:>'${syncedThrough}'`;
      const pageSize = limit ? Math.min(50, limit - totalIngested) : 50;
      pageNumber++;
      
      if (!verbose) {
        process.stdout.write(chalk.gray(`\r  Fetching page ${pageNumber} (${totalIngested} collections so far)...`));
      }
      
      try {
        const response = await this.sourceClient.request(GET_COLLECTIONS_QUERY, {
          variables: {
            first: pageSize,
            after: endCursor,
            query: query
          }
        });
        
        const { edges, pageInfo } = response.data.collections;
        
        if (edges.length === 0) {
          emptyPages++;
          if (!verbose) {
            process.stdout.write(chalk.gray(`\r  Page ${pageNumber} empty, checking for more...`));
          }
          
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            hasMore = false;
            if (!verbose) {
              process.stdout.write('\r' + ' '.repeat(60) + '\r');
            }
            break;
          }
          
          endCursor = pageInfo.endCursor;
          continue;
        }
        
        emptyPages = 0;
        
        for (const edge of edges) {
          const collection = edge.node;
          this.db.upsertSourceCollection(collection);
          
          // Also save collection metafields
          if (collection.metafields?.edges?.length > 0) {
            const metafields = collection.metafields.edges.map(e => e.node);
            this.db.upsertSourceMetafields(metafields, collection.id);
            
            // Extract references from metafields
            let totalRefs = { fileCount: 0, otherCount: 0 };
            for (const metafield of metafields) {
              const references = this.referenceExtractor.extractFromMetafield(collection.id, metafield);
              if (references.length > 0) {
                const counts = await this.referenceExtractor.storeReferences(references);
                totalRefs.fileCount += counts.fileCount;
                totalRefs.otherCount += counts.otherCount;
              }
            }
            if ((totalRefs.fileCount > 0 || totalRefs.otherCount > 0) && verbose) {
              console.log(chalk.gray(`    Found ${totalRefs.fileCount} file refs, ${totalRefs.otherCount} other refs in metafields`));
            }
          }
          
          if (verbose) {
            console.log(chalk.gray(`  Ingested: ${collection.title} (${collection.handle})`));
          }
          
          totalIngested++;
        }
        
        const lastCollection = edges[edges.length - 1].node;
        syncedThrough = lastCollection.updatedAt;
        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;
        
        this.db.setCursor('collections', syncedThrough, endCursor);
        
        if (verbose) {
          console.log(chalk.gray(`  Progress: ${totalIngested} collections ingested`));
        } else if (totalIngested % 50 === 0) {
          process.stdout.write(chalk.gray(`\r  Progress: ${totalIngested} collections ingested...`));
        }
      } catch (error) {
        if (!verbose) {
          process.stdout.write('\r' + ' '.repeat(60) + '\r');
        }
        console.error(chalk.red(`Error ingesting collections: ${error.message}`));
        throw error;
      }
    }
    
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(60) + '\r');
    }
    
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} collections`));
    return totalIngested;
  }
  
  async ingestProducts(verbose = false, limit = null) {
    const cursor = this.db.getCursor('products');
    let syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    let endCursor = cursor?.last_end_cursor;
    
    console.log(chalk.cyan('Ingesting products from source...'));
    
    if (cursor) {
      console.log(chalk.gray(`  Resuming from ${syncedThrough}`));
      
      // Try to get a count of remaining products
      try {
        const countQuery = `
          query CountProducts($query: String!) {
            productsCount(query: $query) {
              count
            }
          }
        `;
        const countResponse = await this.sourceClient.request(countQuery, {
          variables: { query: `updated_at:>'${syncedThrough}'` }
        });
        const remainingCount = countResponse.data.productsCount.count;
        if (remainingCount > 0) {
          console.log(chalk.gray(`  Approximately ${remainingCount} products to ingest`));
        }
      } catch (e) {
        // Count query failed, continue without it
      }
    }
    
    let totalIngested = 0;
    let hasMore = true;
    let pageNumber = 0;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    
    while (hasMore && (!limit || totalIngested < limit)) {
      const query = `updated_at:>'${syncedThrough}'`;
      const pageSize = limit ? Math.min(100, limit - totalIngested) : 100;
      pageNumber++;
      
      if (!verbose) {
        process.stdout.write(chalk.gray(`\r  Fetching page ${pageNumber} (${totalIngested} products so far)...`));
      }
      
      try {
        const response = await this.sourceClient.request(GET_PRODUCTS_WITH_METAFIELDS, {
          variables: {
            first: pageSize,
            after: endCursor,
            query: query
          }
        });
        
        const { edges, pageInfo } = response.data.products;
        
        if (edges.length === 0) {
          emptyPages++;
          if (!verbose) {
            process.stdout.write(chalk.gray(`\r  Page ${pageNumber} empty, checking for more...`));
          }
          
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            hasMore = false;
            if (!verbose) {
              process.stdout.write('\r' + ' '.repeat(60) + '\r');
            }
            break;
          }
          
          endCursor = pageInfo.endCursor;
          continue;
        }
        
        emptyPages = 0;
        
        for (const edge of edges) {
          const product = edge.node;
          
          this.db.upsertSourceProduct(product);
          
          if (product.variants?.edges?.length > 0) {
            const variants = product.variants.edges.map(e => e.node);
            this.db.upsertSourceVariants(variants, product.id);
          }
          
          if (product.metafields?.edges?.length > 0) {
            const metafields = product.metafields.edges.map(e => e.node);
            this.db.upsertSourceMetafields(metafields, product.id);
            
            // Extract references from metafields
            let totalRefs = { fileCount: 0, otherCount: 0 };
            for (const metafield of metafields) {
              const references = this.referenceExtractor.extractFromMetafield(product.id, metafield);
              if (references.length > 0) {
                const counts = await this.referenceExtractor.storeReferences(references);
                totalRefs.fileCount += counts.fileCount;
                totalRefs.otherCount += counts.otherCount;
              }
            }
            if ((totalRefs.fileCount > 0 || totalRefs.otherCount > 0) && verbose) {
              console.log(chalk.gray(`    Found ${totalRefs.fileCount} file refs, ${totalRefs.otherCount} other refs in metafields`));
            }
          }
          
          if (verbose) {
            console.log(chalk.gray(`  Ingested: ${product.title} (${product.handle})`));
          }
          
          totalIngested++;
        }
        
        const lastProduct = edges[edges.length - 1].node;
        syncedThrough = lastProduct.updatedAt;
        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;
        
        this.db.setCursor('products', syncedThrough, endCursor);
        
        if (verbose) {
          console.log(chalk.gray(`  Progress: ${totalIngested} products ingested`));
        } else if (totalIngested % 100 === 0) {
          process.stdout.write(chalk.gray(`\r  Progress: ${totalIngested} products ingested...`));
        }
      } catch (error) {
        if (!verbose) {
          process.stdout.write('\r' + ' '.repeat(60) + '\r');
        }
        console.error(chalk.red(`Error ingesting products: ${error.message}`));
        throw error;
      }
    }
    
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(60) + '\r');
    }
    
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} products`));
    return totalIngested;
  }
  
  async bulkIngest(verbose = false, limit = null) {
    console.log(chalk.bold('\nIngesting source data...'));
    
    // Ingest metaobjects first as they might be referenced by collections and products
    const metaobjectsCount = await this.ingestMetaobjects(verbose, limit);
    const collectionsCount = await this.ingestCollections(verbose, limit);
    const productsCount = await this.ingestProducts(verbose, limit);
    
    return {
      metaobjects: metaobjectsCount,
      collections: collectionsCount,
      products: productsCount
    };
  }
}