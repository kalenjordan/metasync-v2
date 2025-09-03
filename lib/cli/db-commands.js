import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { getShops } from './utils.js';

export function addDbCommands(program) {
  const db = program.command('db')
    .description('Database management commands')
    .configureHelp({
      subcommandTerm: (cmd) => cmd.name()
    })
    .action(() => {
      // When 'db' is called without subcommand, show help
      db.outputHelp();
    });
  
  db.command('reset')
    .description('Reset database for a shop pair')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-f, --force', 'Skip confirmation', false)
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        if (!options.force) {
          const inquirer = (await import('inquirer')).default;
          const { confirm } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'confirm',
              message: `Are you sure you want to reset the database for ${sourceShop.name} → ${targetShop.name}?`,
              default: false
            }
          ]);
          
          if (!confirm) {
            console.log(chalk.yellow('Reset cancelled'));
            return;
          }
        }
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.yellow('Resetting database...'));
        
        database.db.exec(`
          DELETE FROM runs;
          DELETE FROM resource_cursors;
          DELETE FROM id_maps;
          DELETE FROM source_products;
          DELETE FROM source_variants;
          DELETE FROM source_collections;
          DELETE FROM source_metaobjects;
          DELETE FROM source_metafields;
          DELETE FROM source_pages;
          DELETE FROM source_menus;
        `);
        
        console.log(chalk.green(`✓ Database reset complete for ${sourceShop.name} → ${targetShop.name}`));
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
  
  db.command('open')
    .description('Open database in TablePlus')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const { homedir } = await import('os');
        const { join } = await import('path');
        const { execSync } = await import('child_process');
        
        const dbPath = join(homedir(), '.metasync', `${sourceShop.name}__to__${targetShop.name}.db`);
        
        console.log(chalk.cyan(`Opening database: ${sourceShop.name} → ${targetShop.name}`));
        console.log(chalk.gray(`Path: ${dbPath}`));
        
        try {
          // Try to open with TablePlus
          execSync(`open -a TablePlus "${dbPath}"`, { stdio: 'ignore' });
          console.log(chalk.green('✓ Opened in TablePlus'));
        } catch (error) {
          // If TablePlus is not installed, try with default SQLite viewer
          try {
            execSync(`open "${dbPath}"`, { stdio: 'ignore' });
            console.log(chalk.green('✓ Opened with default application'));
          } catch (fallbackError) {
            console.error(chalk.yellow('Could not open database file'));
            console.log(chalk.gray('Make sure TablePlus is installed or set a default app for .db files'));
            console.log(chalk.gray(`Database path: ${dbPath}`));
          }
        }
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
  
  db.command('info')
    .description('Show database path for a shop pair')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const { homedir } = await import('os');
        const { join } = await import('path');
        
        const dbPath = join(homedir(), '.metasync', `${sourceShop.name}__to__${targetShop.name}.db`);
        
        console.log(chalk.bold(`\nDatabase Information\n`));
        console.log(`Shop Pair: ${chalk.cyan(sourceShop.name)} → ${chalk.cyan(targetShop.name)}`);
        console.log(`Path: ${chalk.gray(dbPath)}`);
        
        // Check if database exists
        const { existsSync, statSync } = await import('fs');
        if (existsSync(dbPath)) {
          const stats = statSync(dbPath);
          const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);
          console.log(`Size: ${chalk.gray(sizeMB + ' MB')}`);
          console.log(`Modified: ${chalk.gray(stats.mtime.toISOString())}`);
        } else {
          console.log(chalk.yellow('\nDatabase does not exist yet'));
          console.log(chalk.gray('It will be created when you run your first sync'));
        }
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
}