import chalk from 'chalk';
import { SyncDatabase } from './database.js';
import { DataIngestion } from './ingestion.js';
import { createShopifyClient } from './shopify.js';
import { LocationsApply } from './apply/locations.js';
import { MetafieldDefinitionsApply } from './apply/metafields.js';
import { MetaobjectsApply } from './apply/metaobjects.js';
import { MetaobjectDefinitionsApply } from './apply/metaobject-definitions.js';
import { FilesApply } from './apply/files.js';
import { CollectionsApply } from './apply/collections.js';
import { ProductsApply } from './apply/products.js';
import { PagesApply } from './apply/pages.js';
import { MenusApply } from './apply/menus.js';
import { PublicationsApply } from './apply/publications.js';
import { DeferredResolver } from './apply/deferred-resolver.js';

export function parseResourceTypes(options) {
  const resourceTypes = [];
  if (options.locations) resourceTypes.push('locations');
  if (options.metafieldDefinitions) resourceTypes.push('metafieldDefinitions');
  if (options.metaobjectDefinitions) resourceTypes.push('metaobjectDefinitions');
  if (options.files) resourceTypes.push('files');
  if (options.metaobjects) resourceTypes.push('metaobjects');
  if (options.collections) resourceTypes.push('collections');
  if (options.products) resourceTypes.push('products');
  if (options.pages) resourceTypes.push('pages');
  if (options.menus) resourceTypes.push('menus');
  if (options.publications) resourceTypes.push('publications');
  if (options.definitions) {
    resourceTypes.push('metafieldDefinitions', 'metaobjectDefinitions');
  }
  return resourceTypes;
}

export function clearCursors(database, resourceTypes, fresh, phase = 'all', silent = false) {
  if (!fresh) return;
  
  if (!silent) {
    console.log(chalk.yellow(`  Fresh ${phase} requested - clearing cursors...`));
  }
  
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
        case 'pages':
          cursorName = phase === 'apply' ? 'pages_apply' : 'pages';
          break;
        case 'menus':
          cursorName = phase === 'apply' ? 'menus_apply' : 'menus';
          break;
        case 'publications':
          cursorName = phase === 'apply' ? 'publications_apply' : 'publications';
          break;
        default:
          cursorName = resourceType.toLowerCase();
      }
      
      database.db.prepare("DELETE FROM resource_cursors WHERE resource_type = ?").run(cursorName);
      if (!silent) {
        console.log(chalk.gray(`  Cleared cursor for: ${cursorName}`));
      }
    }
  } else {
    if (phase === 'ingestion') {
      database.db.prepare("DELETE FROM resource_cursors WHERE resource_type NOT LIKE '%_apply'").run();
      if (!silent) {
        console.log(chalk.gray('  Cleared all ingestion cursors'));
      }
    } else if (phase === 'apply') {
      database.db.prepare("DELETE FROM resource_cursors WHERE resource_type LIKE '%_apply'").run();
      if (!silent) {
        console.log(chalk.gray('  Cleared all apply cursors'));
      }
    } else {
      database.db.prepare("DELETE FROM resource_cursors").run();
      if (!silent) {
        console.log(chalk.gray('  Cleared all cursors'));
      }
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
  const ingestion = new DataIngestion(sourceClient, database, { slow: options.slow });
  
  const resourceTypes = parseResourceTypes(options);
  
  // sync command handles the fresh message at the top level
  const silent = true;
  clearCursors(database, resourceTypes, options.fresh, 'ingestion', silent);
  
  let counts;
  if (resourceTypes.length > 0) {
    counts = await ingestion.selectiveIngest(resourceTypes, options.verbose, options.limit, options.fresh);
  } else {
    counts = await ingestion.bulkIngest(options.verbose, options.limit, options.fresh);
  }
  
  database.close();
  return counts;
}

export async function runMapping(sourceShop, targetShop, options) {
  const database = new SyncDatabase(sourceShop.name, targetShop.name);
  const targetClient = createShopifyClient(targetShop);
  
  
  const mapAll = !options.metafieldDefinitions && !options.metaobjectDefinitions && 
                  !options.files && !options.metaobjects && !options.collections && !options.products;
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
  
  if (mapAll || options.files) {
    const { FilesMapper } = await import('./mapping/files.js');
    const filesMapper = new FilesMapper(database, targetClient, { verbose: options.verbose });
    results.files = await filesMapper.map();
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
  
  let run = database.getCurrentRun();
  if (!run) {
    // If no current run, check if --use-last-run flag is provided
    if (options.useLastRun) {
      run = database.getLastCompletedRun();
      if (!run) {
        throw new Error('No completed sync run found. Run "metasync sync" first.');
      }
      // When reusing a completed run, we're essentially starting fresh apply
      console.log(chalk.gray(`Using data from completed run #${run.id}\n`));
    } else {
      throw new Error('No sync run found. Run "metasync ingest" first.');
    }
  } else if (run.phase === 'ingestion') {
    database.updateRunPhase(run.id, 'apply');
  }
  
  const targetClient = createShopifyClient(targetShop);
  
  
  const resourceTypes = parseResourceTypes(options);
  
  // sync command handles the fresh message at the top level
  const silent = true;
  clearCursors(database, resourceTypes, options.fresh, 'apply', silent);
  
  const applyAll = resourceTypes.length === 0;
  const results = {};
  const allNotices = []; // Collect notices from all operations
  
  if (applyAll || resourceTypes.includes('locations')) {
    const locationsApply = new LocationsApply(database, targetClient);
    results.locations = await locationsApply.apply(options.verbose);
  }
  
  if (applyAll || resourceTypes.includes('metafieldDefinitions')) {
    const metafieldDefsApply = new MetafieldDefinitionsApply(database, targetClient);
    results.metafieldDefinitions = await metafieldDefsApply.applyMetafieldDefinitions(options.verbose);
  }
  
  if (applyAll || resourceTypes.includes('metaobjectDefinitions')) {
    const metaobjectDefsApply = new MetaobjectDefinitionsApply(database, targetClient);
    const metaobjectDefResults = await metaobjectDefsApply.applyMetaobjectDefinitions(options.verbose);
    results.metaobjectDefinitions = metaobjectDefResults;
    // Collect notices from metaobject definitions
    if (metaobjectDefResults?.notices?.length > 0) {
      allNotices.push(...metaobjectDefResults.notices);
    }
  }
  
  // Apply files before metaobjects since metaobjects may reference them
  if (applyAll || resourceTypes.includes('files')) {
    const filesApply = new FilesApply(database, targetClient);
    results.files = await filesApply.apply(options.verbose);
    // Always add notice about external videos being skipped
    allNotices.push(`External videos skipped (not yet supported)`);
  }
  
  // Apply metaobjects - they can have references that will be resolved
  if (applyAll || resourceTypes.includes('metaobjects')) {
    const metaobjectsApply = new MetaobjectsApply(database, targetClient, options);
    results.metaobjects = await metaobjectsApply.apply(options.verbose);
  }
  
  // Apply publications before products so mappings are available
  if (applyAll || resourceTypes.includes('publications')) {
    const publicationsApply = new PublicationsApply(database, targetClient);
    results.publications = await publicationsApply.apply(options.verbose);
  }
  
  // Apply collections
  if (applyAll || resourceTypes.includes('collections')) {
    const collectionsApply = new CollectionsApply(database, targetClient);
    results.collections = await collectionsApply.apply(options.verbose);
  }
  
  // Apply products - they can have references that will be resolved
  if (applyAll || resourceTypes.includes('products')) {
    const productsApply = new ProductsApply(database, targetClient, options);
    results.products = await productsApply.apply(options.verbose, options.limit);
    if (results.products.notices) {
      allNotices.push(...results.products.notices);
    }
  }
  
  // Apply pages - they need to be available before menus
  if (applyAll || resourceTypes.includes('pages')) {
    const pagesApply = new PagesApply(database, targetClient);
    results.pages = await pagesApply.apply(options.verbose);
    if (results.pages?.notices) {
      allNotices.push(...results.pages.notices);
    }
  }
  
  // Apply menus - they reference products, collections, and pages
  if (applyAll || resourceTypes.includes('menus')) {
    const menusApply = new MenusApply(database, targetClient);
    results.menus = await menusApply.apply(options.verbose);
    if (results.menus?.notices) {
      allNotices.push(...results.menus.notices);
    }
  }
  
  // Phase 3: Resolve deferred references
  const deferredResolver = new DeferredResolver(database, targetClient);
  const deferredResults = await deferredResolver.resolveDeferred(options.verbose);
  
  // Always show phase summary (not just when verbose)
  if (deferredResults.resolved > 0 || deferredResults.failed > 0) {
    if (!options.verbose) {
      // Show phase header for non-verbose mode when there's work done
      console.log('\n' + chalk.bold('Phase 3: Deferred Resolution') + chalk.gray(' (Cross-references)'));
    }
    
    // Show summary line
    if (deferredResults.failed > 0) {
      console.log(`  ${chalk.red('⚠')} Resolved ${deferredResults.resolved} deferred references, ${deferredResults.failed} failed`);
      allNotices.push(`${deferredResults.failed} references could not be resolved`);
    } else if (deferredResults.resolved > 0) {
      console.log(`  ${chalk.green('✓')} Resolved ${deferredResults.resolved} deferred references`);
    }
    
    results.deferredReferences = {
      resolved: deferredResults.resolved,
      failed: deferredResults.failed
    };
  }
  
  database.completeRun(run.id);
  database.close();
  
  // Add the date-based query note as a notice
  allNotices.push('Files and metaobjects use date-based queries where > includes the exact timestamp');
  
  // Add notices to the results
  if (allNotices.length > 0) {
    results.notices = allNotices;
  }
  
  return results;
}