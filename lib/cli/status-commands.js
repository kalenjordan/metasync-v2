import chalk from 'chalk';
import { readConfig } from '../config.js';
import { createShopifyClient } from '../shopify.js';
import { SyncDatabase } from '../database.js';
import { getShops } from './utils.js';
import { homedir } from 'os';
import { join } from 'path';

export function addStatusCommands(program) {
  program
    .command('status')
    .description('Show sync status including database stats')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .action(async (options) => {
      try {
        const config = await readConfig();
        const { sourceShop, targetShop } = await getShops(options);
        
        // Find the default shops from config
        const defaultSource = config.shops?.find(s => s.defaultSource);
        const defaultTarget = config.shops?.find(s => s.defaultTarget);
        
        console.log(chalk.bold(`\nSync Status: ${sourceShop.name} → ${targetShop.name}\n`));
        
        // Show defaults
        console.log(chalk.cyan('Default Shops:'));
        console.log(`  Source: ${defaultSource ? chalk.green(defaultSource.name) : chalk.gray('(not set)')}`);
        console.log(`  Target: ${defaultTarget ? chalk.blue(defaultTarget.name) : chalk.gray('(not set)')}`);
        console.log();
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        const dbName = `${sourceShop.name}__to__${targetShop.name}.db`;
        const dbPath = join(homedir(), '.metasync', dbName);
        
        console.log(chalk.cyan(`Database:`));
        console.log(`  ${dbName} ${chalk.gray(dbPath)}`);
        console.log();
        
        // Database statistics
        const run = database.getCurrentRun();
        if (run) {
          console.log(chalk.cyan(`Active Run:`));
          console.log(`  ID: #${run.id}`);
          console.log(`  Phase: ${run.phase}`);
          console.log(`  Status: ${run.status}`);
          console.log(`  Started: ${run.started_at}`);
          console.log();
        }
        
        console.log(chalk.cyan('Data Counts:'));
        
        const counts = {
          locations: database.db.prepare('SELECT COUNT(*) as count FROM source_locations').get().count,
          metaobjects: database.db.prepare('SELECT COUNT(*) as count FROM source_metaobjects').get().count,
          collections: database.db.prepare('SELECT COUNT(*) as count FROM source_collections').get().count,
          products: database.db.prepare('SELECT COUNT(*) as count FROM source_products').get().count,
          variants: database.db.prepare('SELECT COUNT(*) as count FROM source_variants').get().count,
          metafields: database.db.prepare('SELECT COUNT(*) as count FROM source_metafields').get().count,
          id_maps: database.db.prepare('SELECT COUNT(*) as count FROM id_maps').get().count
        };
        
        // Count products with metafields
        const productsWithMetafields = database.db.prepare(`
          SELECT COUNT(DISTINCT source_gid) as count 
          FROM source_products 
          WHERE json_extract(json, '$.metafields') IS NOT NULL 
          AND json_array_length(json_extract(json, '$.metafields')) > 0
        `).get().count;
        
        // Count collections with ID maps
        const collectionsWithMaps = database.db.prepare(`
          SELECT COUNT(*) as count 
          FROM id_maps 
          WHERE resource_type = 'collection' AND target_gid IS NOT NULL
        `).get().count;
        
        for (const [table, count] of Object.entries(counts)) {
          console.log(`  ${table}: ${count}`);
        }
        console.log(`  products with metafields: ${productsWithMetafields}`);
        console.log(`  collections with ID maps: ${collectionsWithMaps}`);
        console.log();
        
        // Source shop collection count
        const sourceClient = createShopifyClient(sourceShop);
        
        const sourceQuery = `
          query GetSourceCounts {
            collectionsCount {
              count
            }
            productsCount {
              count
            }
          }
        `;
        
        const sourceResponse = await sourceClient.request(sourceQuery, {
          variables: {}
        });
        
        const sourceCollectionCount = sourceResponse.data.collectionsCount.count;
        const sourceProductCount = sourceResponse.data.productsCount.count;
        
        console.log(chalk.cyan(`Source Store (${sourceShop.name}):`));
        console.log(`  Total collections: ${sourceCollectionCount}`);
        console.log(`  Total products: ${sourceProductCount}`);
        console.log();
        
        // Target shop status (products with metasync tag and collections)
        const targetClient = createShopifyClient(targetShop);
        
        const targetQuery = `
          query GetTargetCounts($productQuery: String!) {
            productsCount(query: $productQuery) {
              count
            }
            collectionsCount {
              count
            }
          }
        `;
        
        const targetResponse = await targetClient.request(targetQuery, {
          variables: {
            productQuery: 'tag:metasync'
          }
        });
        
        const productCount = targetResponse.data.productsCount.count;
        const targetCollectionCount = targetResponse.data.collectionsCount.count;
        
        console.log(chalk.cyan(`Target Store (${targetShop.name}):`));
        console.log(`  Total collections: ${targetCollectionCount}`);
        console.log(`  Products with metasync tag: ${productCount}`);
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
}