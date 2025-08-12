import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { getShops } from './utils.js';

export function addRunsCommand(program) {
  program
    .command('runs')
    .description('List sync runs and their status')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('-v, --verbose', 'Show detailed information', false)
    .option('--clear', 'Clear all runs from the database')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        console.log(chalk.bold(`\nRuns for: ${sourceShop.name} → ${targetShop.name}\n`));
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        if (options.clear) {
          const count = database.db.prepare('DELETE FROM runs').run().changes;
          console.log(chalk.yellow(`Cleared ${count} runs from database`));
          database.close();
          return;
        }
        
        const runs = database.db.prepare(`
          SELECT id, status, phase, started_at, finished_at as completed_at
          FROM runs
          ORDER BY id DESC
          LIMIT 20
        `).all();
        
        if (runs.length === 0) {
          console.log(chalk.gray('No sync runs found'));
          database.close();
          return;
        }
        
        console.log(chalk.cyan(`Found ${runs.length} run(s):\n`));
        
        for (const run of runs) {
          const status = run.status === 'completed' 
            ? chalk.green(run.status) 
            : chalk.yellow(run.status);
          
          const phase = run.phase || 'not started';
          const duration = run.completed_at 
            ? `(${Math.round((new Date(run.completed_at) - new Date(run.started_at)) / 1000)}s)`
            : '';
          
          console.log(`  Run #${run.id}: ${status} - Phase: ${phase} ${duration}`);
          console.log(chalk.gray(`    Started: ${run.started_at}`));
          
          if (run.completed_at) {
            console.log(chalk.gray(`    Completed: ${run.completed_at}`));
          }
          
          if (options.verbose) {
            // Show cursors for this run
            const cursors = database.db.prepare(`
              SELECT resource_type, synced_through, last_end_cursor
              FROM resource_cursors
              ORDER BY resource_type
            `).all();
            
            if (cursors.length > 0) {
              console.log(chalk.gray('    Cursors:'));
              for (const cursor of cursors) {
                const cursorInfo = cursor.last_end_cursor 
                  ? `cursor: ${cursor.last_end_cursor.substring(0, 20)}...`
                  : `synced through: ${cursor.synced_through}`;
                console.log(chalk.gray(`      ${cursor.resource_type}: ${cursorInfo}`));
              }
            }
          }
          console.log();
        }
        
        const currentRun = database.getCurrentRun();
        if (currentRun) {
          console.log(chalk.yellow(`Current active run: #${currentRun.id} (phase: ${currentRun.phase})`));
        }
        
        database.close();
        
      } catch (error) {
        console.error(chalk.red('Failed to list runs:'), error.message);
        process.exit(1);
      }
    });
}