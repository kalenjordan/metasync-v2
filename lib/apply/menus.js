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
  mutation UpdateMenu($id: ID!, $title: String!, $items: [MenuItemUpdateInput!]!) {
    menuUpdate(id: $id, title: $title, items: $items) {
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
    this.notices = [];
    this.skippedCustomerAccountItems = new Set();
    this.skippedMissingResources = new Map(); // Track missing resources by menu
  }
  
  async apply(verbose = false) {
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
        // Show summary message
      const total = counts.created + counts.updated;
      console.log(chalk.green(`  ✓ Applied ${total} menus (${counts.created} created, ${counts.updated} updated)`));
        return counts;
      }
      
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
      
      // Show summary message
      const total = counts.created + counts.updated;
      console.log(chalk.green(`  ✓ Applied ${total} menus (${counts.created} created, ${counts.updated} updated)`));
      
      // Add notice about skipped customer account items
      if (this.skippedCustomerAccountItems.size > 0) {
        const menusList = Array.from(this.skippedCustomerAccountItems).join(', ');
        this.notices.push(`Skipped customer account menu items in: ${menusList} (customer accounts not available in target store)`);
      }
      
      // Add notice about skipped missing resources
      if (this.skippedMissingResources.size > 0) {
        for (const [menu, items] of this.skippedMissingResources) {
          this.notices.push(`Skipped menu items in '${menu}': ${items.join(', ')} (resources not synced to target)`);
        }
      }
      
      // Include notices in the returned counts
      if (this.notices.length > 0) {
        counts.notices = this.notices;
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
    const menuItems = this.buildMenuItems(menuData.items || [], menuData.handle);
    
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
    const menuItems = this.buildMenuItemsForUpdate(menuData.items || [], menuData.handle);
    
    const response = await this.executeMutation(
      UPDATE_MENU_MUTATION,
      { 
        id: menuId, 
        title: menuData.title,
        items: menuItems
      },
      { operation: 'Updating menu', resource: { handle: menuData.handle, name: menuData.title } }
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
  
  buildMenuItems(items, menuHandle) {
    return items.map(item => {
      // Skip customer account page items
      if (item.type === 'CUSTOMER_ACCOUNT_PAGE') {
        if (menuHandle) {
          this.skippedCustomerAccountItems.add(menuHandle);
        }
        return null;
      }
      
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
        } else if (item.type === 'PAGE' || item.type === 'PRODUCT' || item.type === 'COLLECTION') {
          // Skip items that reference resources that don't exist in target
          if (menuHandle) {
            if (!this.skippedMissingResources.has(menuHandle)) {
              this.skippedMissingResources.set(menuHandle, []);
            }
            this.skippedMissingResources.get(menuHandle).push(`${item.title} (${item.type.toLowerCase()})`);
          }
          return null;
        }
      }
      
      // Handle nested items (up to 3 levels deep)
      if (item.items && item.items.length > 0) {
        const nestedItems = this.buildMenuItems(item.items, menuHandle);
        // Only add nested items if there are any after filtering
        if (nestedItems.length > 0) {
          menuItem.items = nestedItems;
        }
      }
      
      return menuItem;
    }).filter(item => item !== null); // Filter out null items
  }
  
  buildMenuItemsForUpdate(items, menuHandle) {
    // For updates, MenuItemUpdateInput has the same structure as MenuItemCreateInput
    // but we'll keep this separate in case the API changes
    return items.map(item => {
      // Skip customer account page items
      if (item.type === 'CUSTOMER_ACCOUNT_PAGE') {
        if (menuHandle) {
          this.skippedCustomerAccountItems.add(menuHandle);
        }
        return null;
      }
      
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
        } else if (item.type === 'PAGE' || item.type === 'PRODUCT' || item.type === 'COLLECTION') {
          // Skip items that reference resources that don't exist in target
          if (menuHandle) {
            if (!this.skippedMissingResources.has(menuHandle)) {
              this.skippedMissingResources.set(menuHandle, []);
            }
            this.skippedMissingResources.get(menuHandle).push(`${item.title} (${item.type.toLowerCase()})`);
          }
          return null;
        }
      }
      
      // Handle nested items (up to 3 levels deep)
      if (item.items && item.items.length > 0) {
        const nestedItems = this.buildMenuItemsForUpdate(item.items, menuHandle);
        // Only add nested items if there are any after filtering
        if (nestedItems.length > 0) {
          menuItem.items = nestedItems;
        }
      }
      
      return menuItem;
    }).filter(item => item !== null); // Filter out null items
  }
  
  getMappedResourceId(sourceId, resourceType) {
    // Map menu item types to database resource types
    const typeMap = {
      'PAGE': 'pages',
      'PRODUCT': 'product',  // Singular in database
      'COLLECTION': 'collection',  // Singular in database
      'BLOG': 'blogs',
      'ARTICLE': 'articles'
    };
    
    const dbResourceType = typeMap[resourceType] || resourceType?.toLowerCase() || 'unknown';
    
    // Try to find the mapped ID for the resource
    const mapping = this.db.db.prepare(`
      SELECT target_gid FROM id_maps 
      WHERE source_gid = ? AND resource_type = ?
    `).get(sourceId, dbResourceType);
    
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