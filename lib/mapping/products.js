import chalk from 'chalk';

export class ProductsMapper {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }

  async mapProducts(verbose = false) {
    console.log(chalk.cyan('Mapping products from target store...'));
    
    const query = `
      query GetProducts($first: Int!, $after: String) {
        products(first: $first, after: $after) {
          edges {
            node {
              id
              handle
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
    let pageCount = 0;
    
    while (hasNextPage) {
      try {
        pageCount++;
        process.stdout.write(chalk.gray(`\r  Loading products... (page ${pageCount}, ${totalMapped} loaded so far)`));
        
        const response = await this.targetClient.request(query, {
          variables: { first: 250, after: cursor }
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
            this.db.setIdMap('product', sourceProduct.source_gid, product.id, product.handle);
            totalMapped++;
            
            if (verbose) {
              console.log(chalk.gray(`\n    Mapped: ${product.handle}`));
            }
          }
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
        console.log(chalk.yellow(`  Warning: Could not load products: ${error.message}`));
        break;
      }
    }
    
    process.stdout.clearLine(0);
    process.stdout.cursorTo(0);
    console.log(chalk.green(`  ✓ Mapped ${totalMapped} products from target store`));
    
    return { mapped: totalMapped };
  }
}