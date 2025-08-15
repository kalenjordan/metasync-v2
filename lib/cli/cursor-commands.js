import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { getShops } from './utils.js';

export function addCursorCommands(program) {
  const cursorCommand = program
    .command('cursor')
    .description('Manage and inspect resource cursors');

  cursorCommand
    .command('list')
    .description('List all resource cursors')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.bold(`\nCursors for: ${sourceShop.name} → ${targetShop.name}\n`));
        
        const cursors = database.db.prepare(`
          SELECT * FROM resource_cursors ORDER BY resource_type
        `).all();
        
        if (cursors.length === 0) {
          console.log(chalk.gray('No cursors found'));
        } else {
          console.log(chalk.bold('Resource Type'.padEnd(30)) + chalk.bold('Synced Through'.padEnd(30)) + chalk.bold('Last End Cursor'));
          console.log('-'.repeat(90));
          
          for (const cursor of cursors) {
            const resourceType = cursor.resource_type.padEnd(30);
            const syncedThrough = (cursor.synced_through || 'null').padEnd(30);
            const endCursor = cursor.last_end_cursor || 'null';
            console.log(resourceType + syncedThrough + endCursor);
          }
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error listing cursors:'), error.message);
        process.exit(1);
      }
    });

  cursorCommand
    .command('get <resourceType>')
    .description('Get cursor for a specific resource type')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .action(async (resourceType, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        const cursor = database.getCursor(resourceType);
        
        console.log(chalk.bold(`\nCursor for ${resourceType}: ${sourceShop.name} → ${targetShop.name}\n`));
        
        if (!cursor) {
          console.log(chalk.gray('No cursor found'));
        } else {
          console.log(chalk.bold('Resource Type:    ') + cursor.resource_type);
          console.log(chalk.bold('Synced Through:   ') + (cursor.synced_through || 'null'));
          console.log(chalk.bold('Last End Cursor:  ') + (cursor.last_end_cursor || 'null'));
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error getting cursor:'), error.message);
        process.exit(1);
      }
    });

  cursorCommand
    .command('set <resourceType> <syncedThrough>')
    .description('Set synced_through for a specific resource type')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('--cursor <cursor>', 'Also set the last_end_cursor')
    .action(async (resourceType, syncedThrough, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        database.setCursor(resourceType, syncedThrough, options.cursor || null);
        
        console.log(chalk.green(`\n✓ Updated cursor for ${resourceType}`));
        console.log(chalk.bold('Resource Type:    ') + resourceType);
        console.log(chalk.bold('Synced Through:   ') + syncedThrough);
        console.log(chalk.bold('Last End Cursor:  ') + (options.cursor || 'null'));
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error setting cursor:'), error.message);
        process.exit(1);
      }
    });

  cursorCommand
    .command('clear <resourceType>')
    .description('Clear cursor for a specific resource type')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .action(async (resourceType, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        database.clearCursor(resourceType);
        
        console.log(chalk.green(`\n✓ Cleared cursor for ${resourceType}`));
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error clearing cursor:'), error.message);
        process.exit(1);
      }
    });

  cursorCommand
    .command('clear-all')
    .description('Clear all cursors')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('--confirm', 'Skip confirmation prompt')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        if (!options.confirm) {
          console.log(chalk.yellow(`\nThis will clear all cursors for: ${sourceShop.name} → ${targetShop.name}`));
          console.log(chalk.yellow('This cannot be undone. Use --confirm to proceed.'));
          return;
        }
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        database.db.prepare('DELETE FROM resource_cursors').run();
        
        console.log(chalk.green(`\n✓ Cleared all cursors`));
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error clearing cursors:'), error.message);
        process.exit(1);
      }
    });
}