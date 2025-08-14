import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { MetafieldDefinitionsApply } from './metafields.js';
import { MetaobjectDefinitionsApply } from './metaobjects.js';

export class DefinitionsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'definitions');
    this.metafieldApply = new MetafieldDefinitionsApply(database, targetClient, options);
    this.metaobjectApply = new MetaobjectDefinitionsApply(database, targetClient);
  }
  
  async applyMetafieldDefinitions(verbose = false) {
    return await this.metafieldApply.applyMetafieldDefinitions(verbose);
  }
  
  async applyMetaobjectDefinitions(verbose = false) {
    return await this.metaobjectApply.applyMetaobjectDefinitions(verbose);
  }
  
  async apply(shouldApplyMetafieldDefs, shouldApplyMetaobjectDefs, verbose = false) {
    return this.standardApply(async () => {
      let totalCreated = 0;
      let totalUpdated = 0;
      let totalSkipped = 0;
      let totalErrors = 0;
      let notices = [];
      
      const results = {
        metafieldDefinitions: null,
        metaobjectDefinitions: null
      };
      
      if (shouldApplyMetafieldDefs) {
        if (verbose) {
          console.log(chalk.gray('    Applying metafield definitions...'));
        }
        results.metafieldDefinitions = await this.metafieldApply.applyMetafieldDefinitions(verbose);
        
        totalCreated += results.metafieldDefinitions.created || 0;
        totalUpdated += results.metafieldDefinitions.updated || 0;
        totalSkipped += results.metafieldDefinitions.skipped || 0;
        totalErrors += results.metafieldDefinitions.errors || 0;
        if (results.metafieldDefinitions.notices) {
          notices = notices.concat(results.metafieldDefinitions.notices);
        }
      }
      
      if (shouldApplyMetaobjectDefs) {
        if (verbose) {
          console.log(chalk.gray('    Applying metaobject definitions...'));
        }
        results.metaobjectDefinitions = await this.metaobjectApply.applyMetaobjectDefinitions(verbose);
        
        totalCreated += results.metaobjectDefinitions.created || 0;
        totalUpdated += results.metaobjectDefinitions.updated || 0;
        totalSkipped += results.metaobjectDefinitions.skipped || 0;
        totalErrors += results.metaobjectDefinitions.errors || 0;
        if (results.metaobjectDefinitions.notices) {
          notices = notices.concat(results.metaobjectDefinitions.notices);
        }
      }
      
      return {
        created: totalCreated,
        updated: totalUpdated,
        skipped: totalSkipped,
        errors: totalErrors,
        notices: notices.length > 0 ? notices : undefined,
        details: results
      };
    }, { verbose });
  }
}