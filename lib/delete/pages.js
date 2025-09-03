import chalk from 'chalk';

const DELETE_PAGE_MUTATION = `
  mutation DeletePage($id: ID!) {
    pageDelete(id: $id) {
      deletedPageId
      userErrors {
        field
        message
      }
    }
  }
`;

export class PagesDelete {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }
  
  async deletePages(options = {}) {
    const { limit, verbose = false, batchSize = 10 } = options;
    
    // Get pages to delete from mappings
    const query = limit 
      ? `SELECT target_gid, handle FROM id_maps WHERE resource_type = 'pages' AND target_gid IS NOT NULL LIMIT ?`
      : `SELECT target_gid, handle FROM id_maps WHERE resource_type = 'pages' AND target_gid IS NOT NULL`;
    
    const pages = limit 
      ? this.db.db.prepare(query).all(limit)
      : this.db.db.prepare(query).all();
    
    if (pages.length === 0) {
      console.log(chalk.gray('  No pages to delete'));
      return { deleted: 0, errors: 0 };
    }
    
    console.log(chalk.cyan(`  Found ${pages.length} pages to delete`));
    
    let deleted = 0;
    let errors = 0;
    
    for (let i = 0; i < pages.length; i += batchSize) {
      const batch = pages.slice(i, i + batchSize);
      
      for (const page of batch) {
        try {
          const result = await this.targetClient.request(DELETE_PAGE_MUTATION, {
            variables: { id: page.target_gid }
          });
          
          if (result.data.pageDelete.userErrors?.length > 0) {
            errors++;
            if (verbose) {
              const errorMessage = result.data.pageDelete.userErrors[0].message;
              console.log(chalk.red(`    ✗ Failed to delete ${page.handle}: ${errorMessage}`));
            }
          } else {
            deleted++;
            // Remove from mappings
            this.db.db.prepare(`DELETE FROM id_maps WHERE target_gid = ? AND resource_type = 'pages'`)
              .run(page.target_gid);
            if (verbose) {
              console.log(chalk.gray(`    ✓ Deleted ${page.handle}`));
            }
          }
        } catch (error) {
          errors++;
          if (verbose) {
            console.log(chalk.red(`    ✗ Error deleting ${page.handle}: ${error.message}`));
          }
        }
      }
      
      if (!verbose && pages.length > batchSize) {
        const progress = Math.min(i + batchSize, pages.length);
        process.stdout.write(`\r  Deleting pages: ${progress}/${pages.length} (${deleted} deleted, ${errors} errors)`);
      }
    }
    
    if (!verbose && pages.length > batchSize) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
    
    console.log(chalk.green(`  ✓ Deleted ${deleted} pages`));
    if (errors > 0) {
      console.log(chalk.red(`  ✗ ${errors} errors`));
    }
    
    return { deleted, errors };
  }
}