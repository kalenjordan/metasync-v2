import chalk from 'chalk';
import { IngestionBase } from '../base/ingestion-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { ReferenceExtractor } from './reference-extractor.js';
import { formatSyncMessage } from '../utils/date-formatter.js';

const GET_PRODUCTS_WITH_METAFIELDS = `
  query GetProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      ${GraphQLBuilder.paginationFragment()}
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
          ${GraphQLBuilder.metafieldsFragment()}
          seo {
            title
            description
          }
        }
      }
    }
  }
`;

export class ProductsIngestion extends IngestionBase {
  constructor(sourceClient, database) {
    super(sourceClient, database, 'products');
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursorData = fresh ? null : this.getCursorData();
    let syncedThrough = cursorData?.synced_through || '1970-01-01T00:00:00Z';
    // Don't use saved endCursor - always start fresh for time-based queries
    let endCursor = null;
    
    if (cursorData && !fresh && verbose) {
      OutputFormatter.gray(`  Resuming from ${syncedThrough}`);
      await this.showRemainingCount(syncedThrough, verbose);
    }
    
    const counts = { created: 0, updated: 0, total: 0 };
    let hasMore = true;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    
    while (hasMore && (!limit || counts.total < limit)) {
      const query = `updated_at:>'${syncedThrough}'`;
      const pageSize = limit ? Math.min(100, limit - counts.total) : 100;
      
      if (!verbose) {
        OutputFormatter.result(`Ingesting products: ${counts.total} processed...`, 2);
        process.stdout.write('\r');
      }
      
      try {
        const response = await this.sourceClient.request(GET_PRODUCTS_WITH_METAFIELDS, {
          variables: { first: pageSize, after: endCursor, query }
        });
        
        const { edges, pageInfo } = response.data.products;
        
        if (edges.length === 0) {
          emptyPages++;
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            break;
          }
          endCursor = pageInfo.endCursor;
          continue;
        }
        
        emptyPages = 0;
        
        for (const edge of edges) {
          await this.processProduct(edge.node, counts, verbose);
          counts.total++;
        }
        
        const lastProduct = edges[edges.length - 1].node;
        syncedThrough = lastProduct.updatedAt;
        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;
        
        // Save NULL for endCursor so next sync starts fresh with time-based query
        this.db.setCursor('products', syncedThrough, null);
        
      } catch (error) {
        if (!verbose) OutputFormatter.clearLine();
        OutputFormatter.error(`Error ingesting products: ${error.message}`);
        throw error;
      }
    }
    
    if (!verbose) OutputFormatter.clearLine();
    const message = `  ✓ Ingested ${counts.total} products (${counts.created} created, ${counts.updated} updated)`;
    const finalMessage = formatSyncMessage(message, syncedThrough === '1970-01-01T00:00:00Z' ? null : syncedThrough, fresh);
    OutputFormatter.success(finalMessage);
    return counts.total;
  }
  
  async showRemainingCount(syncedThrough, verbose) {
    if (!verbose) return;
    
    try {
      const countQuery = GraphQLBuilder.buildQuery('CountProducts', 
        { query: 'String!' },
        'productsCount(query: $query) { count }'
      );
      
      const response = await this.sourceClient.request(countQuery, {
        variables: { query: `updated_at:>'${syncedThrough}'` }
      });
      
      const count = response.data.productsCount.count;
      if (count > 0) {
        OutputFormatter.gray(`  Approximately ${count} products to ingest`);
      }
    } catch (e) {
      // Count query failed, continue without it
    }
  }
  
  async processProduct(product, counts, verbose) {
    // Flatten metafields from edges structure
    if (product.metafields?.edges?.length > 0) {
      product.metafields = product.metafields.edges.map(e => e.node);
    } else {
      product.metafields = [];
    }
    
    const result = this.db.upsertSourceProduct(product);
    counts[result]++;
    
    // Process variants
    if (product.variants?.edges?.length > 0) {
      const variants = product.variants.edges.map(e => e.node);
      this.db.upsertSourceVariants(variants, product.id);
    }
    
    // Process metafields and extract references
    if (product.metafields?.length > 0) {
      this.db.upsertSourceMetafields(product.metafields, product.id);
      await this.extractReferences(product, verbose);
    }
    
    if (verbose) {
      const action = result === 'created' ? 'Created' : 'Updated';
      OutputFormatter.gray(`  ${action}: ${product.title} (${product.handle})`);
    }
  }
  
  async extractReferences(product, verbose) {
    const totalRefs = { fileCount: 0, otherCount: 0 };
    
    for (const metafield of product.metafields) {
      const references = this.referenceExtractor.extractFromMetafield(product.id, metafield);
      if (references.length > 0) {
        const counts = await this.referenceExtractor.storeReferences(references);
        totalRefs.fileCount += counts.fileCount;
        totalRefs.otherCount += counts.otherCount;
      }
    }
    
    if (verbose && (totalRefs.fileCount > 0 || totalRefs.otherCount > 0)) {
      OutputFormatter.gray(`    Found ${totalRefs.fileCount} file refs, ${totalRefs.otherCount} other refs`);
    }
  }
}