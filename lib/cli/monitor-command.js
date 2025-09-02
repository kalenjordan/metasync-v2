import chalk from 'chalk';
import { Command } from 'commander';
import { SyncDatabase } from '../database.js';
import { getShops } from './utils.js';

export function createMonitorCommand() {
  const command = new Command('monitor')
    .description('Monitor sync progress and API throttle status')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.bold(`\n🔄 Sync Monitor: ${chalk.green(sourceShop.name)} → ${chalk.blue(targetShop.name)}\n`));
        
        // Products status
        await displayResourceStatus(database, 'products', '📦 Products');
        
        // Metaobjects status
        await displayResourceStatus(database, 'metaobjects', '📋 Metaobjects');
        
        // Collections status
        await displayResourceStatus(database, 'collections', '📚 Collections');
        
        database.close();
      } catch (error) {
        console.error(chalk.red(`\n✗ Monitor failed: ${error.message}`));
        process.exit(1);
      }
    });
    
  return command;
}

async function displayResourceStatus(database, resourceType, icon) {
  console.log(chalk.cyan(`${icon}:`));
  
  // Get cursor information
  const applyCursor = database.getCursor(`${resourceType}_apply`);
  const ingestCursor = database.getCursor(`${resourceType}_ingest`);
  
  // Get counts
  const sourceCount = getSourceCount(database, resourceType);
  const processedCount = getProcessedCount(database, resourceType, applyCursor);
  
  // Get throttle information
  const throttleStatus = database.getSetting(`sync.${resourceType}.throttleStatus`);
  const apiCost = database.getSetting(`sync.${resourceType}.apiCost`);
  const batchSize = database.getSetting(`sync.${resourceType}.batchSize`);
  const lastUpdate = database.getSetting(`sync.${resourceType}.lastUpdate`);
  
  // Display progress
  if (sourceCount > 0) {
    const percentage = ((processedCount / sourceCount) * 100).toFixed(1);
    console.log(chalk.gray(`  Progress: ${processedCount}/${sourceCount} (${percentage}%)`));
  } else {
    console.log(chalk.gray(`  Status: No data ingested`));
  }
  
  // Display batch size
  if (batchSize) {
    console.log(chalk.gray(`  Batch Size: ${batchSize}`));
  }
  
  // Display throttle status (already parsed by getSetting)
  if (throttleStatus) {
    if (throttleStatus.currentlyAvailable !== undefined && throttleStatus.maximumAvailable !== undefined) {
      const percent = Math.round((throttleStatus.currentlyAvailable / throttleStatus.maximumAvailable) * 100);
      const color = percent > 70 ? chalk.green : percent > 30 ? chalk.yellow : chalk.red;
      console.log(color(`  API Capacity: ${percent}% available`));
    }
  }
  
  // Display API cost (already parsed by getSetting)
  if (apiCost) {
    if (apiCost.requested !== undefined && apiCost.actual !== undefined) {
      console.log(chalk.gray(`  Last API Cost: requested=${apiCost.requested}, actual=${apiCost.actual}`));
    }
  }
  
  // Display last update time
  if (lastUpdate) {
    const timeDiff = Date.now() - new Date(lastUpdate).getTime();
    const seconds = Math.floor(timeDiff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    
    let timeStr;
    if (hours > 0) {
      timeStr = `${hours} hour${hours > 1 ? 's' : ''} ago`;
    } else if (minutes > 0) {
      timeStr = `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
    } else if (seconds > 0) {
      timeStr = `${seconds} second${seconds > 1 ? 's' : ''} ago`;
    } else {
      timeStr = 'just now';
    }
    
    console.log(chalk.gray(`  Last Update: ${timeStr}`));
  }
  
  console.log();
}

function getSourceCount(database, resourceType) {
  try {
    let query;
    switch (resourceType) {
      case 'products':
        query = 'SELECT COUNT(*) as count FROM source_products';
        break;
      case 'metaobjects':
        query = 'SELECT COUNT(*) as count FROM source_metaobjects';
        break;
      case 'collections':
        query = 'SELECT COUNT(*) as count FROM source_collections';
        break;
      default:
        return 0;
    }
    
    const result = database.db.prepare(query).get();
    return result?.count || 0;
  } catch (e) {
    return 0;
  }
}

function getProcessedCount(database, resourceType, cursor) {
  if (!cursor || !cursor.synced_through || cursor.synced_through === '1970-01-01T00:00:00Z') {
    return 0;
  }
  
  try {
    let query;
    switch (resourceType) {
      case 'products':
        query = 'SELECT COUNT(*) as count FROM source_products WHERE updated_at <= ?';
        break;
      case 'metaobjects':
        query = 'SELECT COUNT(*) as count FROM source_metaobjects WHERE updated_at <= ?';
        break;
      case 'collections':
        query = 'SELECT COUNT(*) as count FROM source_collections WHERE updated_at <= ?';
        break;
      default:
        return 0;
    }
    
    const result = database.db.prepare(query).get(cursor.synced_through);
    return result?.count || 0;
  } catch (e) {
    return 0;
  }
}