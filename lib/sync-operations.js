import chalk from 'chalk';
import { SyncDatabase } from './database.js';
import { DataIngestion } from './ingestion.js';
import { createShopifyClient } from './shopify.js';
import { LocationsApply } from './apply/locations.js';
import { DefinitionsApply } from './apply/definitions.js';
import { MetaobjectsApply } from './apply/metaobjects.js';
import { CollectionsApply } from './apply/collections.js';
import { ProductsApply } from './apply/products.js';

export function parseResourceTypes(options) {
  const resourceTypes = [];
  if (options.locations) resourceTypes.push('locations');
  if (options.metafieldDefinitions) resourceTypes.push('metafieldDefinitions');
  if (options.metaobjectDefinitions) resourceTypes.push('metaobjectDefinitions');
  if (options.metaobjects) resourceTypes.push('metaobjects');
  if (options.collections) resourceTypes.push('collections');
  if (options.products) resourceTypes.push('products');
  if (options.definitions) {
    resourceTypes.push('metafieldDefinitions', 'metaobjectDefinitions');
  }
  return resourceTypes;
}

export function clearCursors(database, resourceTypes, fresh, phase = 'all') {
  if (!fresh) return;
  
  console.log(chalk.yellow(`Fresh ${phase} requested - clearing cursors...`));
  
  if (resourceTypes.length > 0) {
    for (const resourceType of resourceTypes) {
      let cursorName;
      switch (resourceType) {
        case 'locations':
          cursorName = phase === 'apply' ? 'locations_apply' : 'locations_ingest';
          break;
        case 'metafieldDefinitions':
          cursorName = phase === 'apply' ? 'metafield_definitions_apply' : 'metafield_definitions';
          break;
        case 'metaobjectDefinitions':
          cursorName = phase === 'apply' ? 'metaobject_definitions_apply' : 'metaobject_definitions';
          break;
        case 'metaobjects':
          cursorName = phase === 'apply' ? 'metaobjects_apply' : 'metaobjects';
          break;
        case 'collections':
          cursorName = phase === 'apply' ? 'collections_apply' : 'collections';
          break;
        case 'products':
          cursorName = phase === 'apply' ? 'products_apply' : 'products';
          break;
        default:
          cursorName = resourceType.toLowerCase();
      }
      
      database.db.prepare("DELETE FROM resource_cursors WHERE resource_type = ?").run(cursorName);
      console.log(chalk.gray(`  Cleared cursor for: ${cursorName}`));
    }
  } else {
    if (phase === 'ingestion') {
      database.db.prepare("DELETE FROM resource_cursors WHERE resource_type NOT LIKE '%_apply'").run();
      console.log(chalk.gray('  Cleared all ingestion cursors'));
    } else if (phase === 'apply') {
      database.db.prepare("DELETE FROM resource_cursors WHERE resource_type LIKE '%_apply'").run();
      console.log(chalk.gray('  Cleared all apply cursors'));
    } else {
      database.db.prepare("DELETE FROM resource_cursors").run();
      console.log(chalk.gray('  Cleared all cursors'));
    }
  }
}

export async function runIngestion(sourceShop, targetShop, options) {
  const database = new SyncDatabase(sourceShop.name, targetShop.name);
  
  const run = database.getCurrentRun() || database.startRun('ingestion');
  
  // Handle run state transitions quietly - the calling command will do the messaging
  if (run.phase === 'apply') {
    database.completeRun(run.id);
    database.startRun('ingestion');
  }
  
  const sourceClient = createShopifyClient(sourceShop);
  const ingestion = new DataIngestion(sourceClient, database);
  
  const resourceTypes = parseResourceTypes(options);
  
  clearCursors(database, resourceTypes, options.fresh, 'ingestion');
  
  let counts;
  if (resourceTypes.length > 0) {
    console.log(chalk.cyan(`Ingesting specific resources: ${resourceTypes.join(', ')}`));
    counts = await ingestion.selectiveIngest(resourceTypes, options.verbose, options.limit, options.fresh);
  } else {
    console.log(chalk.cyan('Ingesting all resource types...'));
    counts = await ingestion.bulkIngest(options.verbose, options.limit, options.fresh);
  }
  
  database.close();
  return counts;
}

export async function runMapping(sourceShop, targetShop, options) {
  const database = new SyncDatabase(sourceShop.name, targetShop.name);
  const targetClient = createShopifyClient(targetShop);
  
  console.log(chalk.bold('Phase: Mapping (Target → Database ID mappings)'));
  console.log(chalk.gray('This creates mappings between source and target entities with matching handles.\n'));
  
  const mapAll = !options.metafieldDefinitions && !options.metaobjectDefinitions && 
                  !options.metaobjects && !options.collections && !options.products;
  const results = {};
  
  if (mapAll || options.metafieldDefinitions) {
    const { MetafieldDefinitionsMapper } = await import('./mapping/metafields.js');
    const metafieldDefinitionsMapper = new MetafieldDefinitionsMapper(database, targetClient);
    results.metafieldDefinitions = await metafieldDefinitionsMapper.mapMetafieldDefinitions(options.verbose);
  }
  
  if (mapAll || options.metaobjectDefinitions) {
    const { MetaobjectDefinitionsMapper } = await import('./mapping/definitions.js');
    const metaobjectDefinitionsMapper = new MetaobjectDefinitionsMapper(database, targetClient);
    results.metaobjectDefinitions = await metaobjectDefinitionsMapper.mapMetaobjectDefinitions(options.verbose);
  }
  
  if (mapAll || options.metaobjects) {
    const { MetaobjectsMapper } = await import('./mapping/metaobjects.js');
    const metaobjectsMapper = new MetaobjectsMapper(database, targetClient);
    results.metaobjects = await metaobjectsMapper.mapMetaobjects(options.verbose);
  }
  
  if (mapAll || options.collections) {
    const { CollectionsMapper } = await import('./mapping/collections.js');
    const collectionsMapper = new CollectionsMapper(database, targetClient);
    results.collections = await collectionsMapper.mapCollections(options.verbose);
  }
  
  if (mapAll || options.products) {
    const { ProductsMapper } = await import('./mapping/products.js');
    const productsMapper = new ProductsMapper(database, targetClient);
    results.products = await productsMapper.mapProducts(options.verbose);
  }
  
  database.close();
  return results;
}

export async function runApply(sourceShop, targetShop, options) {
  const database = new SyncDatabase(sourceShop.name, targetShop.name);
  
  const run = database.getCurrentRun();
  if (!run) {
    throw new Error('No sync run found. Run "metasync ingest" first.');
  }
  
  if (run.phase === 'ingestion') {
    database.updateRunPhase(run.id, 'apply');
  }
  
  const targetClient = createShopifyClient(targetShop);
  
  console.log(chalk.bold('\nPhase: Apply (Database → Target)'));
  
  const resourceTypes = parseResourceTypes(options);
  
  clearCursors(database, resourceTypes, options.fresh, 'apply');
  
  const applyAll = resourceTypes.length === 0;
  const results = {};
  
  if (applyAll || resourceTypes.includes('locations')) {
    const locationsApply = new LocationsApply(database, targetClient);
    results.locations = await locationsApply.apply(options.verbose);
  }
  
  const shouldApplyMetafieldDefs = applyAll || resourceTypes.includes('metafieldDefinitions');
  const shouldApplyMetaobjectDefs = applyAll || resourceTypes.includes('metaobjectDefinitions');
  
  if (shouldApplyMetafieldDefs || shouldApplyMetaobjectDefs) {
    const definitionsApply = new DefinitionsApply(database, targetClient);
    const defResults = await definitionsApply.apply(
      shouldApplyMetafieldDefs,
      shouldApplyMetaobjectDefs,
      options.verbose
    );
    if (shouldApplyMetafieldDefs) results.metafieldDefinitions = defResults.metafieldDefinitions;
    if (shouldApplyMetaobjectDefs) results.metaobjectDefinitions = defResults.metaobjectDefinitions;
  }
  
  if (applyAll || resourceTypes.includes('metaobjects')) {
    const metaobjectsApply = new MetaobjectsApply(database, targetClient);
    results.metaobjects = await metaobjectsApply.apply(options.verbose);
  }
  
  if (applyAll || resourceTypes.includes('collections')) {
    const collectionsApply = new CollectionsApply(database, targetClient);
    results.collections = await collectionsApply.apply(options.verbose);
  }
  
  if (applyAll || resourceTypes.includes('products')) {
    const productsApply = new ProductsApply(database, targetClient);
    results.products = await productsApply.apply(options.verbose, options.limit);
  }
  
  database.completeRun(run.id);
  database.close();
  return results;
}