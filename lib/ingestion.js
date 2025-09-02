import chalk from 'chalk';
import { DefinitionsIngestion } from './ingestion/definitions.js';
import { FilesIngestion } from './ingestion/files.js';
import { MetaobjectsIngestion } from './ingestion/metaobjects.js';
import { CollectionsIngestion } from './ingestion/collections.js';
import { ProductsIngestion } from './ingestion/products.js';
import { LocationsIngest } from './ingest/locations.js';
import { PagesIngestion } from './ingestion/pages.js';
import { MenusIngestion } from './ingestion/menus.js';
import { PublicationsIngestion } from './ingestion/publications.js';

export class DataIngestion {
  constructor(sourceClient, database, options = {}) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.options = options;
    this.definitions = new DefinitionsIngestion(sourceClient, database);
    this.files = new FilesIngestion(sourceClient, database, options);
    this.metaobjects = new MetaobjectsIngestion(sourceClient, database);
    this.collections = new CollectionsIngestion(sourceClient, database, options);
    this.products = new ProductsIngestion(sourceClient, database, options);
    this.locations = new LocationsIngest(database, sourceClient);
    this.pages = new PagesIngestion(sourceClient, database, options);
    this.menus = new MenusIngestion(sourceClient, database, options);
    this.publications = new PublicationsIngestion(sourceClient, database);
  }
  
  async ingestLocations(fresh = false, verbose = false) {
    return await this.locations.ingest(fresh, verbose);
  }
  
  async ingestFiles(verbose = false, limit = null, fresh = false) {
    return await this.files.ingest(verbose, limit, fresh);
  }
  
  async ingestMetaobjects(verbose = false, limit = null, fresh = false) {
    return await this.metaobjects.ingest(verbose, limit, fresh);
  }
  
  async ingestCollections(verbose = false, limit = null, fresh = false) {
    return await this.collections.ingest(verbose, limit, fresh);
  }
  
  async ingestProducts(verbose = false, limit = null, fresh = false) {
    return await this.products.ingest(verbose, limit, fresh);
  }
  
  async ingestDefinitions(verbose = false, fresh = false) {
    return await this.definitions.ingest(verbose, fresh);
  }
  
  async ingestPages(verbose = false, limit = null, fresh = false) {
    return await this.pages.ingest(verbose, limit, fresh);
  }
  
  async ingestMenus(verbose = false, limit = null, fresh = false) {
    return await this.menus.ingest(verbose, limit, fresh);
  }
  
  async ingestPublications(verbose = false, limit = null, fresh = false) {
    return await this.publications.ingest(verbose, limit, fresh);
  }
  
  async selectiveIngest(resourceTypes, verbose = false, limit = null, fresh = false) {
    console.log(chalk.gray('\n  Ingesting selected source data...'));
    
    const counts = {};
    
    // Process each resource type in order
    for (const resourceType of resourceTypes) {
      switch (resourceType) {
        case 'locations':
          const locationResult = await this.ingestLocations(fresh, verbose);
          counts.locations = locationResult.ingested;
          break;
          
        case 'metafieldDefinitions':
          console.log(chalk.cyan('\nIngesting metafield definitions...'));
          counts.metafieldDefinitions = await this.definitions.ingestMetafieldDefinitions(verbose, fresh);
          break;
          
        case 'metaobjectDefinitions':
          console.log(chalk.cyan('\nIngesting metaobject definitions...'));
          counts.metaobjectDefinitions = await this.definitions.ingestMetaobjectDefinitions(verbose);
          break;
          
        case 'files':
          console.log(chalk.cyan('\nIngesting files...'));
          counts.files = await this.ingestFiles(verbose, limit, fresh);
          break;
          
        case 'metaobjects':
          console.log(chalk.cyan('\nIngesting metaobjects...'));
          counts.metaobjects = await this.ingestMetaobjects(verbose, limit, fresh);
          // Fetch file references extracted from metaobjects
          await this.files.fetchMissingFileReferences(verbose);
          break;
          
        case 'collections':
          console.log(chalk.cyan('\nIngesting collections...'));
          counts.collections = await this.ingestCollections(verbose, limit, fresh);
          break;
          
        case 'products':
          console.log(chalk.cyan('\nIngesting products...'));
          counts.products = await this.ingestProducts(verbose, limit, fresh);
          break;
          
        case 'pages':
          console.log(chalk.cyan('\nIngesting pages...'));
          counts.pages = await this.ingestPages(verbose, limit, fresh);
          break;
          
        case 'menus':
          console.log(chalk.cyan('\nIngesting menus...'));
          counts.menus = await this.ingestMenus(verbose, limit, fresh);
          break;
          
        case 'publications':
          console.log(chalk.cyan('\nIngesting publications...'));
          counts.publications = await this.ingestPublications(verbose, limit, fresh);
          break;
      }
    }
    
    return counts;
  }
  
  async bulkIngest(verbose = false, limit = null, fresh = false) {
    if (verbose) {
      console.log(chalk.gray('\n  Ingesting source data...'));
    }
    
    // Ingest locations first - they're needed for product inventory
    const locationsResult = await this.ingestLocations(fresh, verbose);
    
    // Ingest publications early - they're needed for product publication status
    const publicationsCount = await this.ingestPublications(verbose, limit, fresh);
    
    // Ingest definitions - they define the schema
    const definitionCounts = await this.ingestDefinitions(verbose, fresh);
    
    // Ingest files before metaobjects as they might be referenced
    const filesCount = await this.ingestFiles(verbose, limit, fresh);
    
    // Then ingest metaobjects as they might be referenced by collections and products
    const metaobjectsCount = await this.ingestMetaobjects(verbose, limit, fresh);
    
    // Fetch any file references that were extracted from metaobjects
    await this.files.fetchMissingFileReferences(verbose);
    
    const collectionsCount = await this.ingestCollections(verbose, limit, fresh);
    const productsCount = await this.ingestProducts(verbose, limit, fresh);
    
    // Ingest pages before menus as menus might reference them
    const pagesCount = await this.ingestPages(verbose, limit, fresh);
    
    // Ingest menus after products, collections, and pages as they might reference them
    const menusCount = await this.ingestMenus(verbose, limit, fresh);
    
    return {
      locations: locationsResult.ingested,
      publications: publicationsCount,
      metafieldDefinitions: definitionCounts.metafieldDefinitions,
      metaobjectDefinitions: definitionCounts.metaobjectDefinitions,
      files: filesCount,
      metaobjects: metaobjectsCount,
      collections: collectionsCount,
      products: productsCount,
      pages: pagesCount,
      menus: menusCount
    };
  }
}