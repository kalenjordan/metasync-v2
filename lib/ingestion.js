import chalk from 'chalk';
import { DefinitionsIngestion } from './ingestion/definitions.js';
import { MetaobjectsIngestion } from './ingestion/metaobjects.js';
import { CollectionsIngestion } from './ingestion/collections.js';
import { ProductsIngestion } from './ingestion/products.js';

export class DataIngestion {
  constructor(sourceClient, database) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.definitions = new DefinitionsIngestion(sourceClient, database);
    this.metaobjects = new MetaobjectsIngestion(sourceClient, database);
    this.collections = new CollectionsIngestion(sourceClient, database);
    this.products = new ProductsIngestion(sourceClient, database);
  }
  
  async ingestMetaobjects(verbose = false, limit = null) {
    return await this.metaobjects.ingest(verbose, limit);
  }
  
  async ingestCollections(verbose = false, limit = null) {
    return await this.collections.ingest(verbose, limit);
  }
  
  async ingestProducts(verbose = false, limit = null) {
    return await this.products.ingest(verbose, limit);
  }
  
  async ingestDefinitions(verbose = false) {
    return await this.definitions.ingest(verbose);
  }
  
  async bulkIngest(verbose = false, limit = null) {
    console.log(chalk.bold('\nIngesting source data...'));
    
    // Ingest definitions first - they define the schema
    const definitionCounts = await this.ingestDefinitions(verbose);
    
    // Then ingest metaobjects as they might be referenced by collections and products
    const metaobjectsCount = await this.ingestMetaobjects(verbose, limit);
    const collectionsCount = await this.ingestCollections(verbose, limit);
    const productsCount = await this.ingestProducts(verbose, limit);
    
    return {
      metafieldDefinitions: definitionCounts.metafieldDefinitions,
      metaobjectDefinitions: definitionCounts.metaobjectDefinitions,
      metaobjects: metaobjectsCount,
      collections: collectionsCount,
      products: productsCount
    };
  }
}