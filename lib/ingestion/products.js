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
                ${GraphQLBuilder.metafieldsFragment()}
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
          resourcePublicationsV2(first: 10, onlyPublished: false) {
            edges {
              node {
                isPublished
                publication {
                  id
                  name
                }
                publishDate
              }
            }
          }
        }
      }
    }
  }
`;

export class ProductsIngestion extends IngestionBase {
  constructor(sourceClient, database, options = {}) {
    super(sourceClient, database, 'products');
    this.referenceExtractor = new ReferenceExtractor(database);
    this.options = options;
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursorData = fresh ? null : this.getCursorData();
    const syncedThrough = cursorData?.synced_through;
    
    if (cursorData && !fresh && verbose) {
      OutputFormatter.gray(`  Resuming from ${syncedThrough}`);
      await this.showRemainingCount(syncedThrough, verbose);
    }
    
    // Build query filter for active products
    let queryFilter = '';
    if (this.options.active) {
      queryFilter = 'status:active';
      if (verbose) {
        OutputFormatter.gray('  Filtering for active products only');
      }
    }
    
    // Use the new timeBasedPagination method
    return await this.timeBasedPagination(
      GET_PRODUCTS_WITH_METAFIELDS,
      this.processProduct.bind(this),
      {
        verbose,
        limit,
        fresh,
        pageSize: 100,
        maxEmptyPages: 3,
        queryFilter
      }
    );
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
    if (verbose) {
      console.log(chalk.gray(`      Ingesting product: ${product.id} (${product.handle})`));
    }
    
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
      
      // Process each variant
      for (const variant of variants) {
        // Flatten variant metafields from edges structure
        if (variant.metafields?.edges?.length > 0) {
          variant.metafields = variant.metafields.edges.map(e => e.node);
        } else {
          variant.metafields = [];
        }
        
        // Save variant metafields if present
        if (variant.metafields.length > 0) {
          this.db.upsertSourceMetafields(variant.metafields, variant.id);
          
          // Extract references from variant metafields
          for (const metafield of variant.metafields) {
            const references = this.referenceExtractor.extractFromMetafield(variant.id, metafield);
            if (references.length > 0) {
              await this.referenceExtractor.storeReferences(references);
            }
          }
          
          if (verbose) {
            OutputFormatter.gray(`        Variant ${variant.sku || variant.id}: ${variant.metafields.length} metafields`);
          }
        }
      }
      
      this.db.upsertSourceVariants(variants, product.id);
    }
    
    // Process product metafields and extract references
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