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
        
        if (!options.force || !targetShop.canDestroy) {
          if (options.force && !targetShop.canDestroy) {
            console.log(chalk.yellow('Warning: --force flag ignored. Set "canDestroy: true" in config to allow force reset.'));
          }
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
        
        const { homedir } = await import('os');
        const { join } = await import('path');
        const { unlinkSync, existsSync } = await import('fs');
        
        const dbPath = join(homedir(), '.metasync', `${sourceShop.name}__to__${targetShop.name}.db`);
        
        console.log(chalk.yellow('Resetting database...'));
        console.log(chalk.gray(`Database path: ${dbPath}`));
        
        if (existsSync(dbPath)) {
          unlinkSync(dbPath);
          console.log(chalk.green(`✓ Database file deleted for ${sourceShop.name} → ${targetShop.name}`));
        } else {
          console.log(chalk.gray(`Database file did not exist for ${sourceShop.name} → ${targetShop.name}`));
        }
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
  
  db.command('query <sql>')
    .description('Run a SQL query against the database')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-l, --limit <number>', 'Limit number of results', parseInt, 10)
    .option('--json', 'Output results as JSON', false)
    .option('-v, --verbose', 'Show column headers', false)
    .action(async (sql, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        let query = sql.trim();
        
        // Add LIMIT if specified and query doesn't already have one
        if (options.limit && !query.toLowerCase().includes('limit')) {
          query += ` LIMIT ${options.limit}`;
        }
        
        try {
          const results = database.db.prepare(query).all();
          
          if (!options.json) {
            console.log(chalk.bold(`\nQuery Results (${sourceShop.name} → ${targetShop.name})\n`));
            console.log(chalk.gray(`SQL: ${query}\n`));
          }
          
          if (results.length === 0) {
            if (!options.json) {
              console.log(chalk.yellow('No results found'));
            } else {
              console.log('[]');
            }
          } else {
            if (options.json) {
              console.log(JSON.stringify(results, null, 2));
            } else {
              // Use cli-table3 for nice formatting
              const Table = (await import('cli-table3')).default;
              
              // Get column names from first result
              const columns = Object.keys(results[0]);
              
              const table = new Table({
                head: columns.map(col => chalk.cyan(col)),
                style: {
                  head: [],
                  border: ['gray']
                }
              });
              
              // Add rows
              results.forEach(row => {
                const values = columns.map(col => {
                  const value = row[col];
                  if (value === null) return chalk.gray('null');
                  if (typeof value === 'string' && value.length > 50) {
                    return value.substring(0, 47) + '...';
                  }
                  return String(value);
                });
                table.push(values);
              });
              
              console.log(table.toString());
              console.log(chalk.gray(`\n${results.length} row${results.length === 1 ? '' : 's'} returned`));
            }
          }
          
        } catch (error) {
          if (error.message.includes('no such table') || error.message.includes('no such column')) {
            console.error(chalk.red('SQL Error:'), error.message);
            console.log(chalk.yellow('\nTip: Use "metasync db info" to see available tables'));
          } else {
            console.error(chalk.red('SQL Error:'), error.message);
          }
          process.exit(1);
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
}