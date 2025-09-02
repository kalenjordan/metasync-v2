import { ApplyBase } from '../base/apply-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { handleError } from '../utils/error-handler.js';
import chalk from 'chalk';

const CREATE_MENU_MUTATION = `
  mutation CreateMenu($title: String!, $handle: String!, $items: [MenuItemCreateInput!]!) {
    menuCreate(title: $title, handle: $handle, items: $items) {
      menu {
        id
        handle
        title
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_MENU_MUTATION = `
  mutation UpdateMenu($id: ID!, $menu: MenuUpdateInput!) {
    menuUpdate(id: $id, menu: $menu) {
      menu {
        id
        handle
        title
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const DELETE_MENU_MUTATION = `
  mutation DeleteMenu($id: ID!) {
    menuDelete(id: $id) {
      deletedMenuId
      userErrors {
        field
        message
      }
    }
  }
`;

const GET_EXISTING_MENUS_QUERY = `
  query GetExistingMenus {
    menus(first: 250) {
      edges {
        node {
          id
          handle
          title
          isDefault
        }
      }
    }
  }
`;

export class MenusApply extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'menus');
  }
  
  async apply(verbose = false) {
    const startTime = Date.now();
    
    OutputFormatter.phaseHeader('Applying Menus', 'Creating navigation menus in target store');
    
    const counts = { created: 0, updated: 0, errors: 0, skipped: 0 };
    
    try {
      // Get existing menus in target store
      const existingMenus = await this.getExistingMenus();
      const existingByHandle = new Map(
        existingMenus.filter(m => m.handle).map(m => [m.handle, m])
      );
      
      // Get source menus from database
      const sourceMenus = this.db.db.prepare(`
        SELECT source_gid, handle, title, is_default, json 
        FROM source_menus 
        ORDER BY is_default DESC, handle ASC
      `).all();
      
      if (sourceMenus.length === 0) {
        OutputFormatter.warning('No menus found to apply', 2);
        return counts;
      }
      
      OutputFormatter.subOperation(`Processing ${sourceMenus.length} menus...`, 2);
      
      for (const sourceMenu of sourceMenus) {
        const menuData = JSON.parse(sourceMenu.json);
        
        try {
          const existingMenu = existingByHandle.get(sourceMenu.handle);
          
          if (existingMenu) {
            // Update existing menu
            const result = await this.updateMenu(existingMenu.id, menuData, verbose);
            if (result) {
              counts.updated++;
              this.saveMapping(sourceMenu.source_gid, result.id, sourceMenu.handle);
            } else {
              counts.errors++;
            }
          } else {
            // Create new menu
            const result = await this.createMenu(menuData, verbose);
            if (result) {
              counts.created++;
              this.saveMapping(sourceMenu.source_gid, result.id, sourceMenu.handle);
            } else {
              counts.errors++;
            }
          }
        } catch (error) {
          counts.errors++;
          OutputFormatter.error(`Error processing menu ${sourceMenu.handle}: ${error.message}`, 4);
        }
      }
      
      OutputFormatter.completionMessage('menus', counts);
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      if (verbose) {
        OutputFormatter.gray(`Completed in ${duration}s`, 2);
      }
      
      return counts;
    } catch (error) {
      handleError(error, {
        operation: 'Applying menus',
        details: { counts }
      });
      throw error;
    }
  }
  
  async getExistingMenus() {
    const response = await this.targetClient.request(GET_EXISTING_MENUS_QUERY, {});
    
    return response.data.menus.edges.map(edge => edge.node);
  }
  
  async createMenu(menuData, verbose = false) {
    const menuItems = this.buildMenuItems(menuData.items || []);
    
    const response = await this.executeMutation(
      CREATE_MENU_MUTATION,
      { 
        title: menuData.title,
        handle: menuData.handle || menuData.title.toLowerCase().replace(/\s+/g, '-'),
        items: menuItems
      },
      { operation: 'Creating menu', resource: menuData }
    );
    
    if (!response.success) {
      return null;
    }
    
    const result = response.data?.data?.menuCreate || response.data?.menuCreate;
    
    if (!result) {
      return null;
    }
    
    if (result.userErrors?.length > 0) {
      // Don't treat validation errors as fatal - just log them
      if (verbose) {
        OutputFormatter.warning(`CreateMenu validation errors:`, 4);
        result.userErrors.forEach(err => {
          OutputFormatter.warning(`${err.message}`, 6);
        });
      }
      // Still return success if it's just validation warnings
      if (result.menu) {
        return result.menu;
      }
      return null;
    }
    
    if (verbose) {
      OutputFormatter.success(
        `Created menu: ${menuData.handle || 'no-handle'} - "${menuData.title}"`,
        4
      );
    }
    
    return result.menu;
  }
  
  async updateMenu(menuId, menuData, verbose = false) {
    const menuInput = this.buildMenuInput(menuData);
    
    const response = await this.executeMutation(
      UPDATE_MENU_MUTATION,
      { id: menuId, menu: menuInput },
      { operation: 'Updating menu', resource: menuInput }
    );
    
    if (!response.success) {
      return null;
    }
    
    const result = response.data?.data?.menuUpdate || response.data?.menuUpdate;
    
    if (result?.userErrors?.length > 0) {
      // Don't treat validation errors as fatal - just log them
      if (verbose) {
        OutputFormatter.warning(`UpdateMenu validation errors:`, 4);
        result.userErrors.forEach(err => {
          OutputFormatter.warning(`${err.message}`, 6);
        });
      }
      // Still return success if it's just validation warnings
      if (result?.menu) {
        return result.menu;
      }
      return null;
    }
    
    if (verbose) {
      OutputFormatter.result(
        `Updated menu: ${menuData.handle || 'no-handle'} - "${menuData.title}"`,
        4
      );
    }
    
    return result?.menu;
  }
  
  buildMenuInput(menuData) {
    const input = {
      title: menuData.title,
      handle: menuData.handle || undefined,
      items: this.buildMenuItems(menuData.items || [])
    };
    
    // Remove undefined values
    Object.keys(input).forEach(key => {
      if (input[key] === undefined) {
        delete input[key];
      }
    });
    
    return input;
  }
  
  buildMenuItems(items) {
    return items.map(item => {
      const menuItem = {
        title: item.title,
        type: item.type || 'LINK',
        url: item.url || '',
        tags: item.tags || []
      };
      
      // Map resource IDs if they exist
      if (item.resourceId) {
        const mappedId = this.getMappedResourceId(item.resourceId, item.type);
        if (mappedId) {
          menuItem.resourceId = mappedId;
        }
      }
      
      // Handle nested items (up to 3 levels deep)
      if (item.items && item.items.length > 0) {
        menuItem.items = this.buildMenuItems(item.items);
      }
      
      return menuItem;
    });
  }
  
  getMappedResourceId(sourceId, resourceType) {
    // Try to find the mapped ID for the resource
    const mapping = this.db.db.prepare(`
      SELECT target_gid FROM id_maps 
      WHERE source_gid = ? AND resource_type = ?
    `).get(sourceId, resourceType?.toLowerCase() || 'unknown');
    
    return mapping?.target_gid || null;
  }
  
  saveMapping(sourceGid, targetGid, handle) {
    this.db.db.prepare(`
      INSERT OR REPLACE INTO id_maps (
        resource_type, source_gid, target_gid, handle, last_synced_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      'menus',
      sourceGid,
      targetGid,
      handle,
      new Date().toISOString()
    );
  }
}