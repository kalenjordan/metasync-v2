import chalk from 'chalk';
import { createShopifyClient } from './shopify.js';
import { SyncDatabase } from './database.js';
import { DataIngestion } from './ingestion.js';
import { CollectionSync } from './sync/collections.js';
import { ProductSync } from './sync/products.js';

export async function syncProducts(sourceShop, targetShop, options = {}) {
  const { verbose, limit } = options;
  
  console.log(chalk.bold(`\nStarting sync: ${sourceShop.name} → ${targetShop.name}\n`));
  
  const sourceClient = createShopifyClient(sourceShop);
  const targetClient = createShopifyClient(targetShop);
  
  const db = new SyncDatabase(sourceShop.name, targetShop.name);
  
  try {
    let run = db.getCurrentRun();
    
    if (!run) {
      run = { id: db.startRun('ingestion') };
      console.log(chalk.cyan('Starting new sync run'));
    } else {
      console.log(chalk.cyan(`Resuming sync run #${run.id} (phase: ${run.phase})`));
    }
    
    const ingestion = new DataIngestion(sourceClient, db);
    
    console.log(chalk.bold('\n📥 Phase 1: Ingestion (Source → Database)\n'));
    
    const ingestResult = await ingestion.bulkIngest(verbose, limit);
    
    console.log(chalk.bold('\n✅ Ingestion Complete:'));
    console.log(`  Metaobjects: ${ingestResult.metaobjects || 0}`);
    console.log(`  Collections: ${ingestResult.collections}`);
    console.log(`  Products: ${ingestResult.products}`);
    
    console.log(chalk.yellow('\n⚠️  Sync to target not yet implemented - only ingestion phase is active'));
    
    db.finishRun(run.id, 'completed');
    
    return {
      fetched: ingestResult.products,
      created: 0,
      updated: 0,
      skipped: 0,
      errors: 0
    };
    
  } catch (error) {
    console.error(chalk.red('Sync failed:'), error.message);
    if (verbose) {
      console.error(error);
    }
    throw error;
  } finally {
    db.close();
  }
}