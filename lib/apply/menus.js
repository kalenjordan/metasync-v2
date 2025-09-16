import { ApplyBase } from '../base/apply-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { handleError, ValidationError } from '../utils/error-handler.js';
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
    const skippedEmptyMenus = [];
    const skippedReservedMenus = [];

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

        // Skip customer-account-main-menu as it's a reserved Shopify handle
        if (sourceMenu.handle === 'customer-account-main-menu') {
          counts.skipped++;
          skippedReservedMenus.push(sourceMenu.handle);
          if (verbose) {
            OutputFormatter.gray(`Skipped reserved menu: ${sourceMenu.handle} - "${sourceMenu.title}"`, '    ');
          }
          continue;
        }

        // Skip empty menus
        if (!menuData.items || menuData.items.length === 0) {
          counts.skipped++;
          skippedEmptyMenus.push(sourceMenu.handle || sourceMenu.title);
          if (verbose) {
            OutputFormatter.gray(`Skipped empty menu: ${sourceMenu.handle} - "${sourceMenu.title}"`, '    ');
          }
          continue;
        }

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
          // Re-throw the error to stop the sync if it's a validation error
          if (error.name === 'ValidationError') {
            throw error;
          }
          counts.errors++;
          OutputFormatter.error(`Error processing menu ${sourceMenu.handle}: ${error.message}`, '    ');
        }
      }

      // Show summary message
      const total = counts.created + counts.updated;
      if (counts.skipped > 0) {
        console.log(chalk.green(`  ✓ Applied ${total} menus (${counts.created} created, ${counts.updated} updated, ${counts.skipped} skipped)`));
      } else {
        console.log(chalk.green(`  ✓ Applied ${total} menus (${counts.created} created, ${counts.updated} updated)`));
      }

      // Add notice about skipped reserved menus
      if (skippedReservedMenus.length > 0) {
        this.notices.push(`Skipped reserved Shopify menu handles: ${skippedReservedMenus.join(', ')}`);
      }

      // Add notice about skipped empty menus
      if (skippedEmptyMenus.length > 0) {
        this.notices.push(`Skipped empty menus: ${skippedEmptyMenus.join(', ')}`);
      }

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
  
  async getExistingMenuItems(menuId) {
    const query = `query {
      menu(id: "${menuId}") {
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
    }`;
    
    try {
      const response = await this.targetClient.request(query, {});
      return response.data?.menu?.items || [];
    } catch (error) {
      console.warn(`Warning: Could not fetch existing menu items for ${menuId}: ${error.message}`);
      return [];
    }
  }
  
  async mergeMenuItems(existingItems, sourceItems, menuHandle) {
    // Create a map of successfully processed source items by title
    const successfulSourceItems = new Map();
    for (const item of sourceItems) {
      successfulSourceItems.set(item.title.toLowerCase(), item);
    }
    
    // Start with existing items as the base to preserve everything
    const mergedItems = [];
    
    // First, add all existing items
    for (const existingItem of existingItems) {
      const titleKey = existingItem.title.toLowerCase();
      
      // If we have a successfully mapped source item with the same title, use that instead
      if (successfulSourceItems.has(titleKey)) {
        mergedItems.push(successfulSourceItems.get(titleKey));
        // Remove from source items so we don't add it again
        successfulSourceItems.delete(titleKey);
      } else {
        // Keep the existing item unchanged
        const preservedItem = {
          title: existingItem.title,
          type: existingItem.type,
          url: existingItem.url,
          resourceId: existingItem.resourceId,
          tags: existingItem.tags || []
        };
        
        // Handle nested items
        if (existingItem.items && existingItem.items.length > 0) {
          preservedItem.items = existingItem.items.map(nestedItem => ({
            title: nestedItem.title,
            type: nestedItem.type,
            url: nestedItem.url,
            resourceId: nestedItem.resourceId,
            tags: nestedItem.tags || []
          }));
        }
        
        mergedItems.push(preservedItem);
      }
    }
    
    // Add any remaining new source items that don't conflict
    for (const [_, sourceItem] of successfulSourceItems) {
      mergedItems.push(sourceItem);
    }
    
    return mergedItems;
  }
  
  async createMenu(menuData, verbose = false) {
    const menuItems = await this.buildMenuItems(menuData.items || [], menuData.handle);
    const requestedHandle = menuData.handle || menuData.title.toLowerCase().replace(/\s+/g, '-');

    const response = await this.executeMutation(
      CREATE_MENU_MUTATION,
      {
        title: menuData.title,
        handle: requestedHandle,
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
        OutputFormatter.warning(`CreateMenu validation errors:`, '    ');
        result.userErrors.forEach(err => {
          OutputFormatter.warning(`${err.message}`, '      ');
        });
      }
      // Still return success if it's just validation warnings
      if (result.menu) {
        // Check for handle mismatch even with user errors
        if (result.menu.handle !== requestedHandle) {
          throw new ValidationError(
            `Cannot create menu '${requestedHandle}' - Shopify assigned handle '${result.menu.handle}' instead. ` +
            `This typically happens when the handle is reserved or already exists. ` +
            `Please delete existing menus with conflicting handles and try again.`,
            'handle',
            requestedHandle
          );
        }
        return result.menu;
      }
      return null;
    }

    // Check if the created menu's handle matches what we requested
    if (result.menu && result.menu.handle !== requestedHandle) {
      throw new ValidationError(
        `Cannot create menu '${requestedHandle}' - Shopify assigned handle '${result.menu.handle}' instead. ` +
        `This typically happens when the handle is reserved or already exists. ` +
        `Please delete existing menus with conflicting handles and try again.`,
        'handle',
        requestedHandle
      );
    }

    if (verbose) {
      OutputFormatter.success(
        `Created menu: ${result.menu?.handle || 'no-handle'} - "${menuData.title}"`,
        '    '
      );
    }

    return result.menu;
  }
  
  async updateMenu(menuId, menuData, verbose = false) {
    // Get existing menu items from target store first
    const existingMenuItems = await this.getExistingMenuItems(menuId);
    
    // Process source menu items
    const sourceMenuItems = await this.buildMenuItemsForUpdate(menuData.items || [], menuData.handle);
    
    // Merge source items with existing items, preserving items that don't conflict
    const mergedItems = await this.mergeMenuItems(existingMenuItems, sourceMenuItems, menuData.handle);
    
    const response = await this.executeMutation(
      UPDATE_MENU_MUTATION,
      { 
        id: menuId, 
        title: menuData.title,
        items: mergedItems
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
        OutputFormatter.warning(`UpdateMenu validation errors:`, '    ');
        result.userErrors.forEach(err => {
          OutputFormatter.warning(`${err.message}`, '      ');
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
        '    '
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
  
  async buildMenuItems(items, menuHandle) {
    return await this._processMenuItems(items, menuHandle, 'create');
  }
  
  async buildMenuItemsForUpdate(items, menuHandle) {
    return await this._processMenuItems(items, menuHandle, 'update');
  }
  
  async _processMenuItems(items, menuHandle, mode) {
    const processedItems = [];
    
    for (const item of items) {
      // Skip customer account page items (not supported in target)
      if (item.type === 'CUSTOMER_ACCOUNT_PAGE') {
        if (menuHandle) {
          this.skippedCustomerAccountItems.add(menuHandle);
        }
        continue;
      }
      
      const menuItem = {
        title: item.title,
        type: item.type || 'LINK',
        url: item.url || '',
        tags: item.tags || []
      };
      
      // Map resource IDs if they exist
      if (item.resourceId) {
        const mappedId = await this.getMappedResourceId(item.resourceId, item.type);
        if (mappedId) {
          menuItem.resourceId = mappedId;
        } else if (item.type === 'PAGE' || item.type === 'PRODUCT' || item.type === 'COLLECTION') {
          // For missing resources, skip this item entirely to avoid conflicts
          if (menuHandle) {
            if (!this.skippedMissingResources.has(menuHandle)) {
              this.skippedMissingResources.set(menuHandle, []);
            }
            this.skippedMissingResources.get(menuHandle).push(`${item.title} (${item.type.toLowerCase()})`);
          }
          // Skip this item - let the existing target item remain untouched
          continue;
        }
      }
      
      // Handle nested items (up to 3 levels deep)
      if (item.items && item.items.length > 0) {
        const nestedItems = await this._processMenuItems(item.items, menuHandle, mode);
        // Only add nested items if there are any after filtering
        if (nestedItems.length > 0) {
          menuItem.items = nestedItems;
        }
      }
      
      processedItems.push(menuItem);
    }
    
    return processedItems;
  }
  
  async getMappedResourceId(sourceId, resourceType) {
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
    
    if (mapping?.target_gid) {
      return mapping.target_gid;
    }
    
    // If no mapping found, try to find the resource in target store by handle
    return await this.findResourceInTarget(sourceId, resourceType);
  }
  
  async findResourceInTarget(sourceId, resourceType) {
    try {
      // First, get the source resource handle from the database
      let sourceHandle = null;
      
      if (resourceType === 'PAGE') {
        const sourcePages = this.db.db.prepare(`
          SELECT json FROM source_pages WHERE source_gid = ?
        `).get(sourceId);
        if (sourcePages) {
          const pageData = JSON.parse(sourcePages.json);
          sourceHandle = pageData.handle;
        }
      } else if (resourceType === 'COLLECTION') {
        const sourceCollections = this.db.db.prepare(`
          SELECT json FROM source_collections WHERE source_gid = ?
        `).get(sourceId);
        if (sourceCollections) {
          const collectionData = JSON.parse(sourceCollections.json);
          sourceHandle = collectionData.handle;
        }
      } else if (resourceType === 'PRODUCT') {
        const sourceProducts = this.db.db.prepare(`
          SELECT json FROM source_products WHERE source_gid = ?
        `).get(sourceId);
        if (sourceProducts) {
          const productData = JSON.parse(sourceProducts.json);
          sourceHandle = productData.handle;
        }
      }
      
      if (!sourceHandle) {
        return null;
      }
      
      // Query target store for resource with matching handle
      const targetResource = await this.findResourceByHandle(resourceType, sourceHandle);
      
      if (targetResource?.id) {
        // Create mapping for future use
        const typeMap = {
          'PAGE': 'pages',
          'PRODUCT': 'product',
          'COLLECTION': 'collection',
          'BLOG': 'blogs',
          'ARTICLE': 'articles'
        };
        
        this.db.db.prepare(`
          INSERT OR REPLACE INTO id_maps (
            resource_type, source_gid, target_gid, handle, last_synced_at
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          typeMap[resourceType] || resourceType.toLowerCase(),
          sourceId,
          targetResource.id,
          sourceHandle,
          new Date().toISOString()
        );
        
        return targetResource.id;
      }
      
      return null;
    } catch (error) {
      // Don't fail the sync for resource lookup errors, just skip the item
      console.warn(`Warning: Could not lookup ${resourceType} resource ${sourceId}: ${error.message}`);
      return null;
    }
  }
  
  async findResourceByHandle(resourceType, handle) {
    try {
      if (resourceType === 'PAGE') {
        // For pages, we need to fetch all pages and find the one with matching handle
        let hasNextPage = true;
        let cursor = null;
        
        while (hasNextPage) {
          // Build query dynamically to avoid variable issues
          const cursorPart = cursor ? `, after: "${cursor}"` : '';
          const query = `query {
            pages(first: 50${cursorPart}) {
              edges {
                node {
                  id
                  handle
                  title
                }
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }`;
          
          const response = await this.targetClient.request(query, {});
          
          const pages = response.data.pages.edges;
          const matchingPage = pages.find(edge => edge.node.handle === handle);
          
          if (matchingPage) {
            return matchingPage.node;
          }
          
          hasNextPage = response.data.pages.pageInfo.hasNextPage;
          cursor = response.data.pages.pageInfo.endCursor;
        }
        
        return null;
      } else if (resourceType === 'COLLECTION') {
        const query = `query {
          collectionByHandle(handle: "${handle}") { 
            id 
            handle 
            title 
          }
        }`;
        
        const response = await this.targetClient.request(query, {});
        return response.data.collectionByHandle;
      } else if (resourceType === 'PRODUCT') {
        const query = `query {
          productByHandle(handle: "${handle}") { 
            id 
            handle 
            title 
          }
        }`;
        
        const response = await this.targetClient.request(query, {});
        return response.data.productByHandle;
      }
      
      return null;
    } catch (error) {
      console.warn(`Warning: Error querying ${resourceType} by handle "${handle}": ${error.message}`);
      return null;
    }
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