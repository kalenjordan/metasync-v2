import chalk from 'chalk';
import { ReferenceExtractor } from './reference-extractor.js';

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

export class ProductsIngestion {
  constructor(sourceClient, database) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursor = fresh ? null : this.db.getCursor('products');
    let syncedThrough = cursor?.synced_through || '1970-01-01T00:00:00Z';
    let endCursor = fresh ? null : cursor?.last_end_cursor;
    
    console.log(chalk.cyan('  Ingesting products from source...'));
    
    if (cursor && !fresh) {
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
          
          // Flatten metafields from edges structure to array for storage
          if (product.metafields?.edges?.length > 0) {
            product.metafields = product.metafields.edges.map(e => e.node);
          } else {
            product.metafields = [];
          }
          
          this.db.upsertSourceProduct(product);
          
          if (product.variants?.edges?.length > 0) {
            const variants = product.variants.edges.map(e => e.node);
            this.db.upsertSourceVariants(variants, product.id);
          }
          
          if (product.metafields?.length > 0) {
            this.db.upsertSourceMetafields(product.metafields, product.id);
            
            // Extract references from metafields
            let totalRefs = { fileCount: 0, otherCount: 0 };
            for (const metafield of product.metafields) {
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
}