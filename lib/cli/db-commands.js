import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { getShops } from '../../cli.js';

export function addDbCommands(program) {
  const db = program.command('db').description('Database management commands');
  
  db.command('status')
    .description('Show database status for a shop pair')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.bold(`\nDatabase Status: ${sourceShop.name} → ${targetShop.name}\n`));
        
        const run = database.getCurrentRun();
        if (run) {
          console.log(chalk.cyan(`Active Run:`));
          console.log(`  ID: #${run.id}`);
          console.log(`  Phase: ${run.phase}`);
          console.log(`  Status: ${run.status}`);
          console.log(`  Started: ${run.started_at}`);
        } else {
          console.log(chalk.gray('No active run'));
        }
        
        console.log(chalk.cyan('\nCursors:'));
        
        const cursors = ['collections', 'products', 'collections_apply', 'products_apply'];
        for (const type of cursors) {
          const cursor = database.getCursor(type);
          if (cursor) {
            console.log(`  ${type}:`);
            console.log(`    Synced through: ${cursor.synced_through}`);
            if (cursor.last_end_cursor) {
              console.log(`    Cursor: ${cursor.last_end_cursor.substring(0, 20)}...`);
            }
          }
        }
        
        console.log(chalk.cyan('\nData Counts:'));
        
        const counts = {
          metaobjects: database.db.prepare('SELECT COUNT(*) as count FROM source_metaobjects').get().count,
          collections: database.db.prepare('SELECT COUNT(*) as count FROM source_collections').get().count,
          products: database.db.prepare('SELECT COUNT(*) as count FROM source_products').get().count,
          variants: database.db.prepare('SELECT COUNT(*) as count FROM source_variants').get().count,
          metafields: database.db.prepare('SELECT COUNT(*) as count FROM source_metafields').get().count,
          id_maps: database.db.prepare('SELECT COUNT(*) as count FROM id_maps').get().count
        };
        
        for (const [table, count] of Object.entries(counts)) {
          console.log(`  ${table}: ${count}`);
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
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
        `);
        
        console.log(chalk.green(`✓ Database reset complete for ${sourceShop.name} → ${targetShop.name}`));
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
  
  db.command('inspect')
    .description('Inspect specific data in the database')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('--products <limit>', 'Show recent products', parseInt)
    .option('--collections <limit>', 'Show recent collections', parseInt)
    .option('--maps <limit>', 'Show recent ID mappings', parseInt)
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        if (options.products) {
          console.log(chalk.bold(`\nRecent Products (limit: ${options.products}):\n`));
          const products = database.db.prepare(`
            SELECT handle, updated_at, json_extract(json, '$.title') as title
            FROM source_products
            ORDER BY updated_at DESC
            LIMIT ?
          `).all(options.products);
          
          products.forEach((p, i) => {
            console.log(`${i + 1}. ${p.title}`);
            console.log(`   Handle: ${chalk.gray(p.handle)}`);
            console.log(`   Updated: ${chalk.gray(p.updated_at)}`);
          });
        }
        
        if (options.collections) {
          console.log(chalk.bold(`\nRecent Collections (limit: ${options.collections}):\n`));
          const collections = database.db.prepare(`
            SELECT handle, kind, updated_at, json_extract(json, '$.title') as title
            FROM source_collections
            ORDER BY updated_at DESC
            LIMIT ?
          `).all(options.collections);
          
          collections.forEach((c, i) => {
            console.log(`${i + 1}. ${c.title}`);
            console.log(`   Handle: ${chalk.gray(c.handle)}`);
            console.log(`   Type: ${chalk.gray(c.kind)}`);
            console.log(`   Updated: ${chalk.gray(c.updated_at)}`);
          });
        }
        
        if (options.maps) {
          console.log(chalk.bold(`\nRecent ID Mappings (limit: ${options.maps}):\n`));
          const maps = database.db.prepare(`
            SELECT resource_type, handle, source_gid, target_gid, last_synced_at
            FROM id_maps
            ORDER BY last_synced_at DESC
            LIMIT ?
          `).all(options.maps);
          
          maps.forEach((m, i) => {
            console.log(`${i + 1}. ${m.resource_type}: ${m.handle || '(no handle)'}`);
            console.log(`   Source: ${chalk.gray(m.source_gid.substring(0, 30))}...`);
            console.log(`   Target: ${chalk.gray(m.target_gid ? m.target_gid.substring(0, 30) + '...' : '(not mapped)')}`);
            console.log(`   Synced: ${chalk.gray(m.last_synced_at)}`);
          });
        }
        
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
  
  db.command('metafields')
    .description('Show metafield breakdown by type')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.bold(`\nMetafield Breakdown: ${sourceShop.name} → ${targetShop.name}\n`));
        
        // Total count
        const totalCount = database.db.prepare('SELECT COUNT(*) as count FROM source_metafields').get();
        console.log(chalk.cyan(`Total metafields: ${totalCount.count}\n`));
        
        // Breakdown by owner type
        console.log(chalk.bold('By Owner Type:\n'));
        const byOwnerType = database.db.prepare(`
          SELECT 
            CASE 
              WHEN owner_gid LIKE '%/Product/%' THEN 'Product'
              WHEN owner_gid LIKE '%/Collection/%' THEN 'Collection'
              ELSE 'Other'
            END as owner_type,
            COUNT(*) as count
          FROM source_metafields
          GROUP BY owner_type
          ORDER BY count DESC
        `).all();
        
        byOwnerType.forEach(row => {
          console.log(`  ${row.owner_type}: ${chalk.gray(row.count.toLocaleString())}`);
        });
        console.log();
        
        // Breakdown by type
        console.log(chalk.bold('By Type:\n'));
        const byType = database.db.prepare(`
          SELECT type, COUNT(*) as count
          FROM source_metafields
          GROUP BY type
          ORDER BY count DESC
        `).all();
        
        byType.forEach((row, i) => {
          const percentage = ((row.count / totalCount.count) * 100).toFixed(1);
          console.log(`${i + 1}. ${row.type}`);
          console.log(`   Count: ${chalk.gray(row.count.toLocaleString())}`);
          console.log(`   Percentage: ${chalk.gray(percentage + '%')}`);
          console.log();
        });
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
  
  db.command('show')
    .description('Show pretty-printed JSON for a resource by ID')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .argument('<gid>', 'Global ID (e.g., gid://shopify/Metaobject/123456)')
    .action(async (gid, options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.bold(`\nLooking up: ${gid}\n`));
        
        // Determine resource type from GID
        let result = null;
        let resourceType = null;
        
        if (gid.includes('/Metaobject/')) {
          resourceType = 'Metaobject';
          result = database.db.prepare(`
            SELECT json FROM source_metaobjects WHERE source_gid = ?
          `).get(gid);
        } else if (gid.includes('/Product/')) {
          resourceType = 'Product';
          result = database.db.prepare(`
            SELECT json FROM source_products WHERE source_gid = ?
          `).get(gid);
        } else if (gid.includes('/Collection/')) {
          resourceType = 'Collection';
          result = database.db.prepare(`
            SELECT json FROM source_collections WHERE source_gid = ?
          `).get(gid);
        } else if (gid.includes('/ProductVariant/')) {
          resourceType = 'Variant';
          result = database.db.prepare(`
            SELECT json FROM source_variants WHERE source_gid = ?
          `).get(gid);
        } else {
          console.error(chalk.red('Unsupported resource type in GID'));
          console.log(chalk.gray('Supported types: Metaobject, Product, Collection, ProductVariant'));
          database.close();
          return;
        }
        
        if (result) {
          const data = JSON.parse(result.json);
          
          console.log(chalk.cyan(`Type: ${resourceType}`));
          
          // Show key fields based on type
          if (resourceType === 'Metaobject') {
            console.log(chalk.cyan(`Handle: ${data.handle || '(no handle)'}`));
            console.log(chalk.cyan(`Type: ${data.type}`));
          } else if (resourceType === 'Product' || resourceType === 'Collection') {
            console.log(chalk.cyan(`Title: ${data.title}`));
            console.log(chalk.cyan(`Handle: ${data.handle}`));
          } else if (resourceType === 'Variant') {
            console.log(chalk.cyan(`Title: ${data.title}`));
            console.log(chalk.cyan(`SKU: ${data.sku || '(no SKU)'}`));
          }
          
          console.log(chalk.cyan(`Updated: ${data.updatedAt}\n`));
          
          console.log(chalk.bold('Full JSON:\n'));
          console.log(JSON.stringify(data, null, 2));
          
          // For metaobjects, also show field breakdown
          if (resourceType === 'Metaobject' && data.fields) {
            console.log(chalk.bold('\nField Breakdown:\n'));
            data.fields.forEach(field => {
              console.log(chalk.cyan(`${field.key}:`));
              console.log(`  Type: ${chalk.gray(field.type)}`);
              
              // Pretty print value based on type
              let value = field.value;
              if (typeof value === 'string') {
                try {
                  // Try to parse JSON values
                  const parsed = JSON.parse(value);
                  value = JSON.stringify(parsed, null, 2);
                } catch (e) {
                  // Not JSON, use as-is
                }
              }
              
              if (typeof value === 'object') {
                console.log(`  Value: ${JSON.stringify(value, null, 2).split('\n').join('\n  ')}`);
              } else {
                console.log(`  Value: ${chalk.gray(value)}`);
              }
              console.log();
            });
          }
          
          // Show related metafields if any
          const metafields = database.db.prepare(`
            SELECT COUNT(*) as count FROM source_metafields WHERE owner_gid = ?
          `).get(gid);
          
          if (metafields.count > 0) {
            console.log(chalk.bold(`\nRelated Metafields: ${metafields.count}\n`));
            
            const topMetafields = database.db.prepare(`
              SELECT ns, key, type FROM source_metafields 
              WHERE owner_gid = ? 
              LIMIT 5
            `).all(gid);
            
            topMetafields.forEach(mf => {
              console.log(`  ${mf.ns}.${mf.key} (${chalk.gray(mf.type)})`);
            });
            
            if (metafields.count > 5) {
              console.log(chalk.gray(`  ... and ${metafields.count - 5} more`));
            }
          }
        } else {
          console.error(chalk.red(`Resource not found: ${gid}`));
          console.log(chalk.gray('Make sure the resource has been ingested'));
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
  
  db.command('list')
    .description('List resources with their GIDs')
    .option('-s, --source <shop>', 'Source shop name (uses default if not specified)')
    .option('-t, --target <shop>', 'Target shop name (uses default if not specified)')
    .option('--type <type>', 'Resource type (products, collections, metaobjects, variants)', 'products')
    .option('--limit <number>', 'Number of items to show', parseInt, 10)
    .option('--search <term>', 'Search term for handle or title')
    .action(async (options) => {
      try {
        const { sourceShop, targetShop } = await getShops(options);
        
        const database = new SyncDatabase(sourceShop.name, targetShop.name);
        
        console.log(chalk.bold(`\n${options.type.charAt(0).toUpperCase() + options.type.slice(1)} in ${sourceShop.name}:\n`));
        
        let query;
        let params = [];
        
        switch(options.type) {
          case 'products':
            query = `
              SELECT source_gid, json_extract(json, '$.title') as title, handle
              FROM source_products
              ${options.search ? 'WHERE handle LIKE ? OR json_extract(json, "$.title") LIKE ?' : ''}
              ORDER BY json_extract(json, '$.updatedAt') DESC
              LIMIT ?
            `;
            if (options.search) {
              params.push(`%${options.search}%`, `%${options.search}%`);
            }
            params.push(options.limit);
            break;
            
          case 'collections':
            query = `
              SELECT source_gid, json_extract(json, '$.title') as title, handle
              FROM source_collections
              ${options.search ? 'WHERE handle LIKE ? OR json_extract(json, "$.title") LIKE ?' : ''}
              ORDER BY json_extract(json, '$.updatedAt') DESC
              LIMIT ?
            `;
            if (options.search) {
              params.push(`%${options.search}%`, `%${options.search}%`);
            }
            params.push(options.limit);
            break;
            
          case 'metaobjects':
            query = `
              SELECT source_gid, handle, type
              FROM source_metaobjects
              ${options.search ? 'WHERE handle LIKE ? OR type LIKE ?' : ''}
              ORDER BY updated_at DESC
              LIMIT ?
            `;
            if (options.search) {
              params.push(`%${options.search}%`, `%${options.search}%`);
            }
            params.push(options.limit);
            break;
            
          case 'variants':
            query = `
              SELECT source_gid, sku, json_extract(json, '$.title') as title
              FROM source_variants
              ${options.search ? 'WHERE sku LIKE ? OR json_extract(json, "$.title") LIKE ?' : ''}
              ORDER BY updated_at DESC
              LIMIT ?
            `;
            if (options.search) {
              params.push(`%${options.search}%`, `%${options.search}%`);
            }
            params.push(options.limit);
            break;
            
          default:
            console.error(chalk.red('Invalid type. Choose from: products, collections, metaobjects, variants'));
            database.close();
            return;
        }
        
        const results = database.db.prepare(query).all(...params);
        
        results.forEach((item, i) => {
          console.log(`${i + 1}. ${chalk.cyan(item.source_gid)}`);
          if (options.type === 'metaobjects') {
            console.log(`   Handle: ${chalk.gray(item.handle || '(no handle)')}`);
            console.log(`   Type: ${chalk.gray(item.type)}`);
          } else if (options.type === 'variants') {
            console.log(`   SKU: ${chalk.gray(item.sku || '(no SKU)')}`);
            console.log(`   Title: ${chalk.gray(item.title)}`);
          } else {
            console.log(`   Title: ${chalk.gray(item.title)}`);
            console.log(`   Handle: ${chalk.gray(item.handle)}`);
          }
          console.log();
        });
        
        if (results.length === 0) {
          console.log(chalk.gray('No items found'));
        }
        
        database.close();
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        process.exit(1);
      }
    });
}