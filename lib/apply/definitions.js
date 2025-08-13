import { MetafieldDefinitionsApply } from './metafields.js';
import { MetaobjectDefinitionsApply } from './metaobjects.js';

export class DefinitionsApply {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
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
    let metafieldResults = null;
    let metaobjectResults = null;
    
    if (shouldApplyMetafieldDefs) {
      metafieldResults = await this.applyMetafieldDefinitions(verbose);
    }
    
    if (shouldApplyMetaobjectDefs) {
      metaobjectResults = await this.applyMetaobjectDefinitions(verbose);
    }
    
    return {
      metafieldDefinitions: metafieldResults,
      metaobjectDefinitions: metaobjectResults
    };
  }
}