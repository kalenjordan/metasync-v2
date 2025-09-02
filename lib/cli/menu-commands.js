import { Command } from 'commander';
import chalk from 'chalk';
import { SyncDatabase } from '../database.js';
import { createShopifyClient } from '../shopify.js';
import { getShops, formatShopPair } from './utils.js';
import { OutputFormatter } from '../utils/output.js';

const LIST_MENUS_QUERY = `
  query ListMenus {
    menus(first: 250) {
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
          }
        }
      }
    }
  }
`;

const GET_MENU_QUERY = `
  query GetMenu($handle: String!) {
    menuByHandle(handle: $handle) {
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
`;

export function registerMenuCommands(program) {
  const menuCommand = new Command('menu')
    .description('[list, view] Manage navigation menus');
  
  // List menus
  menuCommand
    .command('list')
    .description('List all menus from a shop')
    .option('-s, --shop <shop>', 'Shop name')
    .option('--source', 'List from source shop (default)')
    .option('--target', 'List from target shop')
    .option('--local', 'List from local database')
    .action(async (options) => {
      try {
        if (options.local) {
          // List from database
          const { sourceShop, targetShop } = await getShops({});
          const database = new SyncDatabase(sourceShop.name, targetShop.name);
          
          const menus = database.db.prepare(`
            SELECT handle, title, is_default, json 
            FROM source_menus 
            ORDER BY is_default DESC, handle ASC
          `).all();
          
          if (menus.length === 0) {
            console.log(chalk.gray('No menus found in database'));
            return;
          }
          
          console.log(chalk.cyan('\nMenus in database:'));
          menus.forEach(menu => {
            const data = JSON.parse(menu.json);
            const defaultTag = menu.is_default ? chalk.green(' [DEFAULT]') : '';
            const itemCount = data.items?.length || 0;
            console.log(`  ${menu.handle || 'no-handle'} - "${menu.title}"${defaultTag} (${itemCount} items)`);
          });
          
          database.close();
        } else {
          // List from shop
          const { sourceShop, targetShop } = await getShops(options);
          const shop = options.target ? targetShop : (options.shop ? 
            (sourceShop.name === options.shop ? sourceShop : targetShop) : sourceShop);
          
          const client = createShopifyClient(shop);
          const response = await client.request(LIST_MENUS_QUERY);
          const menus = response.menus.edges.map(edge => edge.node);
          
          if (menus.length === 0) {
            console.log(chalk.gray(`No menus found in ${shop.name}`));
            return;
          }
          
          console.log(chalk.cyan(`\nMenus in ${shop.name}:`));
          menus.forEach(menu => {
            const defaultTag = menu.isDefault ? chalk.green(' [DEFAULT]') : '';
            const itemCount = menu.items?.length || 0;
            console.log(`  ${menu.handle || 'no-handle'} - "${menu.title}"${defaultTag} (${itemCount} items)`);
          });
        }
      } catch (error) {
        console.error(chalk.red('Error listing menus:'), error.message);
        process.exit(1);
      }
    });
  
  // View menu details
  menuCommand
    .command('view <handle>')
    .description('View detailed information about a menu')
    .option('-s, --shop <shop>', 'Shop name')
    .option('--source', 'View from source shop (default)')
    .option('--target', 'View from target shop')
    .option('--local', 'View from local database')
    .action(async (handle, options) => {
      try {
        if (options.local) {
          // View from database
          const { sourceShop, targetShop } = await getShops({});
          const database = new SyncDatabase(sourceShop.name, targetShop.name);
          
          const menu = database.db.prepare(`
            SELECT json FROM source_menus WHERE handle = ?
          `).get(handle);
          
          if (!menu) {
            console.log(chalk.red(`Menu with handle "${handle}" not found in database`));
            database.close();
            return;
          }
          
          const data = JSON.parse(menu.json);
          displayMenu(data);
          
          database.close();
        } else {
          // View from shop
          const { sourceShop, targetShop } = await getShops(options);
          const shop = options.target ? targetShop : (options.shop ? 
            (sourceShop.name === options.shop ? sourceShop : targetShop) : sourceShop);
          
          const client = createShopifyClient(shop);
          const response = await client.request(GET_MENU_QUERY, { handle });
          
          if (!response.menuByHandle) {
            console.log(chalk.red(`Menu with handle "${handle}" not found in ${shop.name}`));
            return;
          }
          
          displayMenu(response.menuByHandle);
        }
      } catch (error) {
        console.error(chalk.red('Error viewing menu:'), error.message);
        process.exit(1);
      }
    });
  
  program.addCommand(menuCommand);
}

function displayMenu(menu, indent = 0) {
  const spaces = '  '.repeat(indent);
  
  if (indent === 0) {
    console.log(chalk.cyan('\nMenu Details:'));
    console.log(`  Handle: ${menu.handle || 'no-handle'}`);
    console.log(`  Title: ${menu.title}`);
    console.log(`  Default: ${menu.isDefault ? 'Yes' : 'No'}`);
    console.log(`  ID: ${menu.id}`);
    
    if (menu.items && menu.items.length > 0) {
      console.log(chalk.cyan('\n  Menu Items:'));
      menu.items.forEach(item => displayMenuItem(item, 2));
    } else {
      console.log(chalk.gray('\n  No menu items'));
    }
  }
}

function displayMenuItem(item, indent) {
  const spaces = '  '.repeat(indent);
  console.log(`${spaces}• ${item.title}`);
  console.log(`${spaces}  URL: ${item.url || 'N/A'}`);
  
  if (item.type) {
    console.log(`${spaces}  Type: ${item.type}`);
  }
  
  if (item.resourceId) {
    console.log(`${spaces}  Resource: ${item.resourceId}`);
  }
  
  if (item.tags && item.tags.length > 0) {
    console.log(`${spaces}  Tags: ${item.tags.join(', ')}`);
  }
  
  // Display nested items
  if (item.items && item.items.length > 0) {
    item.items.forEach(subItem => displayMenuItem(subItem, indent + 1));
  }
}