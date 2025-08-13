import chalk from 'chalk';
import { clearLine, cursorTo } from '../utils/terminal.js';

export class ProductsMapper {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }

  async mapProducts(verbose = false) {
    process.stdout.write(chalk.cyan('  Mapping products from target store...'));
    
    const query = `
      query GetProducts($first: Int!, $after: String) {
        products(first: $first, after: $after) {
          edges {
            node {
              id
              handle
              variants(first: 100) {
                edges {
                  node {
                    id
                    sku
                    selectedOptions {
                      name
                      value
                    }
                  }
                }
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
    
    let cursor = null;
    let hasNextPage = true;
    let totalMapped = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let pageCount = 0;
    
    while (hasNextPage) {
      try {
        pageCount++;
        process.stdout.write(chalk.gray(`\r  Loading products... (page ${pageCount}, ${totalMapped} loaded so far)`));
        
        const response = await this.targetClient.request(query, {
          variables: { first: 50, after: cursor }
        });
        
        const { edges, pageInfo } = response.data.products;
        
        for (const edge of edges) {
          const product = edge.node;
          
          // Check if we have a source product with this handle
          const sourceProduct = this.db.db.prepare(`
            SELECT source_gid FROM source_products WHERE handle = ?
          `).get(product.handle);
          
          if (sourceProduct) {
            // Create or update the ID mapping
            const result = this.db.setIdMap('product', sourceProduct.source_gid, product.id, product.handle);
            
            if (result === 'created') {
              totalCreated++;
            } else {
              totalUpdated++;
            }
            
            totalMapped++;
            
            if (verbose) {
              console.log(chalk.gray(`\n    ${result === 'created' ? 'Created mapping' : 'Updated mapping'}: ${product.handle}`));
            }
            
            // Map variants
            if (product.variants?.edges?.length > 0) {
              const sourceVariants = this.db.getVariantsByProductGid(sourceProduct.source_gid);
              const targetVariants = product.variants.edges.map(e => e.node);
              
              for (const sourceVariant of sourceVariants) {
                // Build composite key from source variant options
                const sourceOpts = sourceVariant.selectedOptions || [];
                const compositeKey = `${product.handle}::${sourceOpts[0]?.value || ''}::${sourceOpts[1]?.value || ''}::${sourceOpts[2]?.value || ''}`;
                
                // Try to match by SKU first if available
                let targetVariant = null;
                if (sourceVariant.sku) {
                  targetVariant = targetVariants.find(tv => tv.sku === sourceVariant.sku);
                }
                
                // If no SKU match, try matching by options
                if (!targetVariant) {
                  targetVariant = targetVariants.find(tv => {
                    const targetOpts = tv.selectedOptions || [];
                    return targetOpts[0]?.value === sourceOpts[0]?.value &&
                           targetOpts[1]?.value === sourceOpts[1]?.value &&
                           targetOpts[2]?.value === sourceOpts[2]?.value;
                  });
                }
                
                // Fallback to position matching if counts match
                if (!targetVariant && targetVariants.length === sourceVariants.length) {
                  const sourceIndex = sourceVariants.indexOf(sourceVariant);
                  targetVariant = targetVariants[sourceIndex];
                }
                
                if (targetVariant) {
                  this.db.setIdMap(
                    'variant',
                    sourceVariant.id,
                    targetVariant.id,
                    compositeKey
                  );
                  if (verbose) {
                    console.log(chalk.gray(`      Mapped variant: ${compositeKey}`));
                  }
                }
              }
            }
          }
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        clearLine();
        cursorTo(0);
        console.log(chalk.yellow(`  Warning: Could not load products: ${error.message}`));
        break;
      }
    }
    
    clearLine();
    cursorTo(0);
    // Clear the "Mapping..." line and replace with the result
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    console.log(chalk.green(`  ✓ Mapped ${totalMapped} products (${totalCreated} created, ${totalUpdated} updated)`));
    
    return { mapped: totalMapped };
  }
}