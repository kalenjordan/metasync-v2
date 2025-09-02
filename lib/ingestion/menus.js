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
    
    OutputFormatter.phaseHeader('Ingesting Menus', 'Fetching navigation menus from source store');
    
    const counts = { fetched: 0, saved: 0, errors: 0 };
    
    try {
      await this.paginatedFetch(
        GET_MENUS_QUERY,
        {},
        'data.menus',
        async (menu) => {
          try {
            await this.saveMenu(menu);
            counts.saved++;
            
            if (verbose) {
              OutputFormatter.result(
                `Menu: ${menu.handle || 'no-handle'} - "${menu.title}" (${menu.items?.length || 0} items)`,
                4
              );
            }
          } catch (error) {
            counts.errors++;
            OutputFormatter.error(`Error saving menu ${menu.handle}: ${error.message}`, 4);
          }
        },
        { 
          verbose, 
          limit,
          resourceName: 'menus',
          counts 
        }
      );
      
      OutputFormatter.completionMessage('menus', counts);
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      if (verbose) {
        OutputFormatter.gray(`Completed in ${duration}s`, 2);
      }
      
      return counts.saved;
    } catch (error) {
      OutputFormatter.error(`Menu ingestion failed: ${error.message}`);
      throw error;
    }
  }
  
  async saveMenu(menu) {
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
  }
}