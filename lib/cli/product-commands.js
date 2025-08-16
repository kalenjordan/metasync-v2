import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';

export function registerProductCommands(program) {
  const productCommand = program
    .command('product')
    .description('Manage and inspect products');

  productCommand
    .command('view <handle>')
    .description('View product details by handle in source, database, and target')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('--source-only', 'Only show source store data')
    .option('--db-only', 'Only show database data')
    .option('--target-only', 'Only show target store data')
    .action(async (handleOrGid, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\n🔍 Looking up product: ${handleOrGid}\n`));
        
        // Initialize database
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        // Determine if input is a GID or handle
        const isGid = handleOrGid.startsWith('gid://');
        
        const PRODUCT_BY_HANDLE_QUERY = `
          query GetProductByHandle($handle: String!) {
            productByHandle(handle: $handle) {
              id
              handle
              title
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
                    selectedOptions {
                      name
                      value
                    }
                  }
                }
              }
              metafields(first: 100) {
                edges {
                  node {
                    id
                    namespace
                    key
                    value
                    type
                  }
                }
              }
            }
          }
        `;
        
        const PRODUCT_BY_ID_QUERY = `
          query GetProductById($id: ID!) {
            product(id: $id) {
              id
              handle
              title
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
                    selectedOptions {
                      name
                      value
                    }
                  }
                }
              }
              metafields(first: 100) {
                edges {
                  node {
                    id
                    namespace
                    key
                    value
                    type
                  }
                }
              }
            }
          }
        `;
        
        // Helper function to display product details
        const displayProductDetails = (product, storeName) => {
          console.log(chalk.cyan(`  ${storeName} Store:`));
          if (!product) {
            console.log(chalk.red('    Product not found'));
            return;
          }
          
          console.log(`    ID: ${product.id}`);
          console.log(`    Handle: ${product.handle}`);
          console.log(`    Title: ${product.title}`);
          console.log(`    Status: ${product.status}`);
          console.log(`    Vendor: ${product.vendor || '(none)'}`);
          console.log(`    Type: ${product.productType || '(none)'}`);
          console.log(`    Tags: ${product.tags.join(', ') || '(none)'}`);
          console.log(`    Updated: ${product.updatedAt}`);
          
          if (product.options && product.options.length > 0) {
            console.log(`    Options:`);
            product.options.forEach(opt => {
              console.log(`      ${opt.name}: [${opt.values.join(', ')}]`);
            });
          }
          
          if (product.variants?.edges?.length > 0) {
            console.log(`    Variants: ${product.variants.edges.length}`);
            product.variants.edges.forEach(({ node: variant }) => {
              console.log(`      - ${variant.title} (SKU: ${variant.sku || 'none'}, Price: $${variant.price})`);
            });
          }
          
          if (product.metafields?.edges?.length > 0) {
            console.log(`    Metafields: ${product.metafields.edges.length}`);
            product.metafields.edges.forEach(({ node: mf }) => {
              console.log(`      - ${mf.namespace}.${mf.key} (${mf.type})`);
            });
          }
        };
        
        // 1. Look up in source store
        if (!options.dbOnly && !options.targetOnly) {
          const sourceClient = createShopifyClient(sourceShop);
          const query = isGid ? PRODUCT_BY_ID_QUERY : PRODUCT_BY_HANDLE_QUERY;
          const variables = isGid ? { id: handleOrGid } : { handle: handleOrGid };
          
          try {
            const response = await sourceClient.request(query, { variables });
            const product = isGid ? response.data.product : response.data.productByHandle;
            displayProductDetails(product, 'Source');
          } catch (error) {
            console.log(chalk.red(`  Source Store: Error - ${error.message}`));
          }
          console.log();
        }
        
        // 2. Look up in database
        if (!options.sourceOnly && !options.targetOnly) {
          console.log(chalk.cyan('  Database:'));
          
          let dbProduct;
          if (isGid) {
            dbProduct = database.db.prepare('SELECT * FROM source_products WHERE source_gid = ?').get(handleOrGid);
          } else {
            dbProduct = database.db.prepare('SELECT * FROM source_products WHERE handle = ?').get(handleOrGid);
          }
          
          if (dbProduct) {
            console.log(`    Found: ${dbProduct.handle}`);
            console.log(`    Source GID: ${dbProduct.source_gid}`);
            
            // Check for ID mapping
            const mapping = database.db.prepare('SELECT * FROM id_maps WHERE source_gid = ? AND resource_type = ?')
              .get(dbProduct.source_gid, 'product');
            
            if (mapping && mapping.target_gid) {
              console.log(chalk.green(`    Mapped to target: ${mapping.target_gid}`));
            } else {
              console.log(chalk.yellow('    Not yet mapped to target'));
            }
            
            // Count variants
            const variantCount = database.db.prepare('SELECT COUNT(*) as count FROM source_variants WHERE product_gid = ?')
              .get(dbProduct.source_gid).count;
            console.log(`    Variants in DB: ${variantCount}`);
            
            // Count metafields
            const metafieldCount = database.db.prepare('SELECT COUNT(*) as count FROM source_metafields WHERE owner_gid = ?')
              .get(dbProduct.source_gid).count;
            console.log(`    Metafields in DB: ${metafieldCount}`);
          } else {
            console.log(chalk.red('    Product not found in database'));
          }
          console.log();
        }
        
        // 3. Look up in target store  
        if (!options.sourceOnly && !options.dbOnly) {
          const targetClient = createShopifyClient(targetShop);
          
          // If we have a mapping, use the target GID
          let targetLookup = handleOrGid;
          if (!isGid) {
            const dbProduct = database.db.prepare('SELECT source_gid FROM source_products WHERE handle = ?').get(handleOrGid);
            if (dbProduct) {
              const mapping = database.db.prepare('SELECT target_gid FROM id_maps WHERE source_gid = ? AND resource_type = ?')
                .get(dbProduct.source_gid, 'product');
              if (mapping && mapping.target_gid) {
                targetLookup = mapping.target_gid;
              }
            }
          }
          
          const query = targetLookup.startsWith('gid://') ? PRODUCT_BY_ID_QUERY : PRODUCT_BY_HANDLE_QUERY;
          const variables = targetLookup.startsWith('gid://') ? { id: targetLookup } : { handle: targetLookup };
          
          try {
            const response = await targetClient.request(query, { variables });
            const product = targetLookup.startsWith('gid://') ? response.data.product : response.data.productByHandle;
            displayProductDetails(product, 'Target');
          } catch (error) {
            console.log(chalk.red(`  Target Store: Error - ${error.message}`));
          }
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Product view failed:'), error.message);
        process.exit(1);
      }
    });
}