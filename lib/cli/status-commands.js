import chalk from 'chalk';
import { readConfig } from '../config.js';
import { createShopifyClient } from '../shopify.js';

export function addStatusCommands(program) {
  program
    .command('status')
    .description('Show sync status for a shop')
    .option('-s, --shop <shop>', 'Shop name to check (uses default target if not specified)')
    .option('-l, --limit <number>', 'Number of recent products to show', parseInt, 5)
    .action(async (options) => {
      try {
        const config = await readConfig();
        
        if (!config.shops || config.shops.length === 0) {
          console.error(chalk.red('No shops configured'));
          process.exit(1);
        }

        // Find the shop to check
        let shop;
        if (options.shop) {
          shop = config.shops.find(s => s.name === options.shop);
          if (!shop) {
            console.error(chalk.red(`Shop "${options.shop}" not found`));
            process.exit(1);
          }
        } else {
          shop = config.shops.find(s => s.defaultTarget);
          if (!shop) {
            console.error(chalk.red('No shop specified and no default target configured'));
            console.log(chalk.gray('Use -s to specify a shop or set defaultTarget: true in config'));
            process.exit(1);
          }
        }

        console.log(chalk.bold(`\nSync Status for ${shop.name}\n`));
        
        const client = createShopifyClient(shop);
        
        // Query for products with metasync tag
        const query = `
          query GetMetasyncProducts($first: Int!, $query: String!) {
            productsCount(query: $query) {
              count
            }
            products(first: $first, query: $query, sortKey: UPDATED_AT, reverse: true) {
              edges {
                node {
                  id
                  title
                  handle
                  updatedAt
                  createdAt
                  tags
                }
              }
            }
          }
        `;
        
        const response = await client.request(query, {
          variables: {
            first: options.limit,
            query: 'tag:metasync'
          }
        });
        
        const count = response.data.productsCount.count;
        const products = response.data.products.edges.map(e => e.node);
        
        console.log(chalk.cyan(`Total synced products: ${count}`));
        
        if (products.length > 0) {
          console.log(chalk.cyan(`\nMost recently updated (showing ${products.length}):\n`));
          
          products.forEach((product, index) => {
            const updatedDate = new Date(product.updatedAt);
            const createdDate = new Date(product.createdAt);
            const isNew = Math.abs(updatedDate - createdDate) < 60000; // Within 1 minute
            
            console.log(`${index + 1}. ${product.title}`);
            console.log(`   Handle: ${chalk.gray(product.handle)}`);
            console.log(`   Updated: ${chalk.gray(updatedDate.toLocaleString())}`);
            if (isNew) {
              console.log(`   ${chalk.green('(newly created)')}`);
            }
            console.log();
          });
        } else {
          console.log(chalk.gray('\nNo products synced yet.'));
        }
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
}