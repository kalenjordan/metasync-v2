import { IngestionBase } from '../base/ingestion-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { formatSyncMessage } from '../utils/date-formatter.js';
import chalk from 'chalk';

const GET_MENUS_QUERY = `
  query GetMenus($first: Int!, $after: String) {
    menus(first: $first, after: $after) {
      ${GraphQLBuilder.paginationFragment()}
      edges {
        node {
          id
          handle
          title
          isDefault
          items {
            id
            title
            url
            type
            resourceId
            tags
            items {
              id
              title
              url
              type
              resourceId
              tags
              items {
                id
                title
                url
                type
                resourceId
                tags
              }
            }
          }
        }
      }
    }
  }
`;

export class MenusIngestion extends IngestionBase {
  constructor(sourceClient, database, options = {}) {
    super(sourceClient, database, 'menus');
    this.options = options;
  }

  async ingest(verbose = false, limit = null, fresh = false) {
    const startTime = Date.now();
    
    const counts = { created: 0, updated: 0, errors: 0, total: 0 };
    
    try {
      await this.paginatedFetch(
        GET_MENUS_QUERY,
        {},
        'data.menus',
        async (menu) => {
          const result = await this.saveMenu(menu);
          counts[result]++;
          counts.total++;
          
          if (verbose) {
            OutputFormatter.result(
              `Menu: ${menu.handle || 'no-handle'} - "${menu.title}" (${menu.items?.length || 0} items)`,
              '    '
            );
          }
          
          // Return the result for the base class to process
          return { [result]: true };
        },
        { 
          verbose, 
          limit,
          resourceName: 'menus',
          counts 
        }
      );
      
      // Clear progress line if not verbose
      if (!verbose) {
        OutputFormatter.clearLine();
      }
      
      // Show completion message similar to other entities
      const message = `  ✓ Ingested ${counts.total} menus (${counts.created} created, ${counts.updated} updated)`;
      console.log(chalk.green(message));
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      if (verbose) {
        OutputFormatter.gray(`Completed in ${duration}s`, 2);
      }
      
      return counts.total;
    } catch (error) {
      OutputFormatter.error(`Menu ingestion failed: ${error.message}`);
      throw error;
    }
  }
  
  async saveMenu(menu) {
    // Check if menu already exists
    const existing = this.db.db.prepare(`
      SELECT source_gid FROM source_menus WHERE source_gid = ?
    `).get(menu.id);
    
    const stmt = this.db.db.prepare(`
      INSERT OR REPLACE INTO source_menus (
        source_gid, handle, title, is_default, updated_at, json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      menu.id,
      menu.handle || null,
      menu.title,
      menu.isDefault ? 1 : 0,
      new Date().toISOString(),
      JSON.stringify(menu)
    );
    
    return existing ? 'updated' : 'created';
  }
}