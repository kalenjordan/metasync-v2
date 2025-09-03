import chalk from 'chalk';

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

export class MenusDelete {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async deleteMenus(options = {}) {
    const { limit, verbose = false, batchSize = 10 } = options;
    
    // Get menus to delete from mappings
    const query = limit 
      ? `SELECT target_gid, handle FROM id_maps WHERE resource_type = 'menus' AND target_gid IS NOT NULL LIMIT ?`
      : `SELECT target_gid, handle FROM id_maps WHERE resource_type = 'menus' AND target_gid IS NOT NULL`;
    
    const menus = limit 
      ? this.db.db.prepare(query).all(limit)
      : this.db.db.prepare(query).all();
    
    if (menus.length === 0) {
      console.log(chalk.gray('  No menus to delete'));
      return { deleted: 0, errors: 0 };
    }
    
    console.log(chalk.cyan(`  Found ${menus.length} menus to delete`));
    
    let deleted = 0;
    let errors = 0;
    
    for (let i = 0; i < menus.length; i += batchSize) {
      const batch = menus.slice(i, i + batchSize);
      
      for (const menu of batch) {
        try {
          const result = await this.targetClient.request(DELETE_MENU_MUTATION, {
            variables: { id: menu.target_gid }
          });
          
          if (result.data.menuDelete.userErrors?.length > 0) {
            errors++;
            if (verbose) {
              const errorMessage = result.data.menuDelete.userErrors[0].message;
              console.log(chalk.red(`    ✗ Failed to delete ${menu.handle}: ${errorMessage}`));
            }
          } else {
            deleted++;
            // Remove from mappings
            this.db.db.prepare(`DELETE FROM id_maps WHERE target_gid = ? AND resource_type = 'menus'`)
              .run(menu.target_gid);
            if (verbose) {
              console.log(chalk.gray(`    ✓ Deleted ${menu.handle}`));
            }
          }
        } catch (error) {
          errors++;
          if (verbose) {
            console.log(chalk.red(`    ✗ Error deleting ${menu.handle}: ${error.message}`));
          }
        }
      }
      
      if (!verbose && menus.length > batchSize) {
        const progress = Math.min(i + batchSize, menus.length);
        process.stdout.write(`\r  Deleting menus: ${progress}/${menus.length} (${deleted} deleted, ${errors} errors)`);
      }
    }
    
    if (!verbose && menus.length > batchSize) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
    
    console.log(chalk.green(`  ✓ Deleted ${deleted} menus`));
    if (errors > 0) {
      console.log(chalk.red(`  ✗ ${errors} errors`));
    }
    
    return { deleted, errors };
  }
}