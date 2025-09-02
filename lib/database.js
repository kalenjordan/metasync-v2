import Database from 'better-sqlite3';
import { homedir } from 'os';
import { join, dirname } from 'path';
import { mkdirSync, existsSync } from 'fs';

export class SyncDatabase {
  constructor(sourceShop, targetShop) {
    const dbDir = join(homedir(), '.metasync');
    if (!existsSync(dbDir)) {
      mkdirSync(dbDir, { recursive: true });
    }
    
    const dbPath = join(dbDir, `${sourceShop}__to__${targetShop}.db`);
    this.db = new Database(dbPath);
    
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
    
    this.initSchema();
    this.runMigrations();
  }
  
  runMigrations() {
    // Migration to update runs table to remove 'mapping' phase
    // This handles existing databases that might have the old schema
    try {
      // Update any runs that are currently in 'mapping' phase to 'apply'
      this.db.prepare(`
        UPDATE runs SET phase = 'apply' WHERE phase = 'mapping'
      `).run();
    } catch (error) {
      // Ignore errors - the column might already have the correct constraint
    }
  }
  
  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        status TEXT NOT NULL DEFAULT 'in_progress',
        phase TEXT CHECK(phase IN ('ingestion', 'apply', 'completed')),
        started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        finished_at DATETIME
      );
      
      CREATE TABLE IF NOT EXISTS resource_cursors (
        resource_type TEXT PRIMARY KEY,
        synced_through TEXT,
        last_end_cursor TEXT
      );
      
      CREATE TABLE IF NOT EXISTS id_maps (
        resource_type TEXT NOT NULL,
        source_gid TEXT NOT NULL,
        target_gid TEXT,
        handle TEXT,
        aux_key TEXT,
        last_synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (resource_type, source_gid)
      );
      
      CREATE INDEX IF NOT EXISTS idx_id_maps_handle 
        ON id_maps(resource_type, handle);
      
      CREATE INDEX IF NOT EXISTS idx_id_maps_aux 
        ON id_maps(resource_type, aux_key);
      
      CREATE TABLE IF NOT EXISTS source_locations (
        source_gid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_locations_name
        ON source_locations(name);
      
      CREATE TABLE IF NOT EXISTS source_products (
        source_gid TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_products_updated 
        ON source_products(updated_at);
      
      CREATE INDEX IF NOT EXISTS idx_source_products_handle 
        ON source_products(handle);
      
      CREATE TABLE IF NOT EXISTS source_variants (
        source_gid TEXT PRIMARY KEY,
        product_gid TEXT NOT NULL,
        sku TEXT,
        opt1 TEXT,
        opt2 TEXT,
        opt3 TEXT,
        position INTEGER,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_variants_product 
        ON source_variants(product_gid);
      
      CREATE INDEX IF NOT EXISTS idx_source_variants_sku 
        ON source_variants(sku);
      
      CREATE TABLE IF NOT EXISTS source_collections (
        source_gid TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        kind TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_collections_updated 
        ON source_collections(updated_at);
      
      CREATE INDEX IF NOT EXISTS idx_source_collections_handle 
        ON source_collections(handle);
      
      CREATE TABLE IF NOT EXISTS source_metaobjects (
        source_gid TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        handle TEXT,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_metaobjects_type_handle 
        ON source_metaobjects(type, handle);
      
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE TABLE IF NOT EXISTS source_metafields (
        owner_gid TEXT NOT NULL,
        ns TEXT NOT NULL,
        key TEXT NOT NULL,
        type TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        value_json TEXT NOT NULL,
        PRIMARY KEY (owner_gid, ns, key)
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_metafields_owner 
        ON source_metafields(owner_gid);
      
      CREATE TABLE IF NOT EXISTS source_files (
        source_gid TEXT PRIMARY KEY,
        owner_gid TEXT NOT NULL,
        owner_type TEXT NOT NULL,
        field_key TEXT,
        url TEXT,
        mime_type TEXT,
        size INTEGER,
        width INTEGER,
        height INTEGER,
        alt TEXT,
        created_at TEXT,
        json TEXT
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_files_owner 
        ON source_files(owner_gid);
      
      CREATE INDEX IF NOT EXISTS idx_source_files_owner_type 
        ON source_files(owner_type);
      
      CREATE TABLE IF NOT EXISTS source_metafield_definitions (
        source_gid TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        owner_type TEXT NOT NULL,
        type TEXT NOT NULL,
        description TEXT,
        validation_status TEXT,
        json TEXT NOT NULL,
        UNIQUE(namespace, key, owner_type)
      );
      
      CREATE TABLE IF NOT EXISTS source_metaobject_definitions (
        type TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        access TEXT,
        json TEXT NOT NULL
      );
      
      CREATE TABLE IF NOT EXISTS deferred_references (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT NOT NULL,
        entity_gid TEXT NOT NULL,
        field_path TEXT NOT NULL,
        reference_type TEXT NOT NULL,
        source_reference_gid TEXT NOT NULL,
        metadata TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE INDEX IF NOT EXISTS idx_deferred_references_entity 
        ON deferred_references(entity_gid);
      
      CREATE INDEX IF NOT EXISTS idx_deferred_references_source 
        ON deferred_references(source_reference_gid);
      
      CREATE TABLE IF NOT EXISTS source_pages (
        source_gid TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT,
        template_suffix TEXT,
        published_at TEXT,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_pages_handle 
        ON source_pages(handle);
      
      CREATE INDEX IF NOT EXISTS idx_source_pages_updated 
        ON source_pages(updated_at);
      
      CREATE TABLE IF NOT EXISTS source_menus (
        source_gid TEXT PRIMARY KEY,
        handle TEXT,
        title TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_menus_handle 
        ON source_menus(handle);
      
      CREATE INDEX IF NOT EXISTS idx_source_menus_default 
        ON source_menus(is_default);
      
      CREATE TABLE IF NOT EXISTS source_publications (
        source_gid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        auto_publish INTEGER NOT NULL DEFAULT 0,
        supports_future_publishing INTEGER NOT NULL DEFAULT 0,
        json TEXT NOT NULL
      );
      
      CREATE INDEX IF NOT EXISTS idx_source_publications_name 
        ON source_publications(name);
    `);
  }
  
  startRun(phase = 'ingestion') {
    const result = this.db.prepare(`
      INSERT INTO runs (status, phase) VALUES ('in_progress', ?)
    `).run(phase);
    return {
      id: result.lastInsertRowid,
      status: 'in_progress',
      phase: phase
    };
  }
  
  finishRun(runId, status = 'completed') {
    this.db.prepare(`
      UPDATE runs SET status = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(status, runId);
  }
  
  getCurrentRun() {
    return this.db.prepare(`
      SELECT * FROM runs WHERE status = 'in_progress' ORDER BY id DESC LIMIT 1
    `).get();
  }
  
  getLastCompletedRun() {
    return this.db.prepare(`
      SELECT * FROM runs WHERE status = 'completed' ORDER BY id DESC LIMIT 1
    `).get();
  }
  
  updateRunPhase(runId, phase) {
    this.db.prepare(`
      UPDATE runs SET phase = ? WHERE id = ?
    `).run(phase, runId);
  }
  
  completeRun(runId) {
    this.db.prepare(`
      UPDATE runs SET status = 'completed', finished_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(runId);
  }
  
  getCursor(resourceType) {
    return this.db.prepare(`
      SELECT * FROM resource_cursors WHERE resource_type = ?
    `).get(resourceType);
  }
  
  setCursor(resourceType, syncedThrough, lastEndCursor = null) {
    this.db.prepare(`
      INSERT OR REPLACE INTO resource_cursors (resource_type, synced_through, last_end_cursor)
      VALUES (?, ?, ?)
    `).run(resourceType, syncedThrough, lastEndCursor);
  }
  
  clearCursor(resourceType) {
    this.db.prepare(`
      DELETE FROM resource_cursors WHERE resource_type = ?
    `).run(resourceType);
  }
  
  clearCursorsLike(pattern) {
    this.db.prepare(`
      DELETE FROM resource_cursors WHERE resource_type LIKE ?
    `).run(pattern);
  }
  
  getIdMap(resourceType, sourceGid) {
    return this.db.prepare(`
      SELECT * FROM id_maps WHERE resource_type = ? AND source_gid = ?
    `).get(resourceType, sourceGid);
  }
  
  getIdMapByHandle(resourceType, handle) {
    return this.db.prepare(`
      SELECT * FROM id_maps WHERE resource_type = ? AND handle = ?
    `).get(resourceType, handle);
  }
  
  getIdMapByAuxKey(resourceType, auxKey) {
    return this.db.prepare(`
      SELECT * FROM id_maps WHERE resource_type = ? AND aux_key = ?
    `).get(resourceType, auxKey);
  }
  
  setIdMap(resourceType, sourceGid, targetGid, handle = null, auxKey = null) {
    // Check if exists
    const existing = this.db.prepare(`
      SELECT source_gid FROM id_maps WHERE resource_type = ? AND source_gid = ?
    `).get(resourceType, sourceGid);
    
    this.db.prepare(`
      INSERT OR REPLACE INTO id_maps (resource_type, source_gid, target_gid, handle, aux_key, last_synced_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(resourceType, sourceGid, targetGid, handle, auxKey);
    
    return existing ? 'updated' : 'created';
  }
  
  // Helper methods for metafield definition mappings
  setMetafieldDefinitionMapping(namespace, key, ownerType, targetGid, pinnedPosition = null) {
    // Create a composite key for the aux_key field
    const auxKey = `${namespace}.${key}_${ownerType}`;
    // Store pinned position in handle field (not ideal but available)
    const pinnedPosStr = pinnedPosition !== null ? pinnedPosition.toString() : null;
    return this.setIdMap('metafield_definition', auxKey, targetGid, pinnedPosStr, auxKey);
  }
  
  getMetafieldDefinitionMapping(namespace, key, ownerType) {
    const auxKey = `${namespace}.${key}_${ownerType}`;
    return this.getIdMapByAuxKey('metafield_definition', auxKey);
  }
  
  upsertSourceProduct(product) {
    // Check if exists
    const existing = this.db.prepare(`
      SELECT source_gid FROM source_products WHERE source_gid = ?
    `).get(product.id);
    
    this.db.prepare(`
      INSERT OR REPLACE INTO source_products (source_gid, handle, updated_at, json)
      VALUES (?, ?, ?, ?)
    `).run(product.id, product.handle, product.updatedAt, JSON.stringify(product));
    
    return existing ? 'updated' : 'created';
  }
  
  upsertSourceVariants(variants, productGid) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO source_variants (source_gid, product_gid, sku, opt1, opt2, opt3, position, updated_at, json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    const transaction = this.db.transaction((variants) => {
      for (const variant of variants) {
        const opts = variant.selectedOptions || [];
        stmt.run(
          variant.id,
          productGid,
          variant.sku,
          opts[0]?.value || null,
          opts[1]?.value || null,
          opts[2]?.value || null,
          variant.position,
          variant.updatedAt || new Date().toISOString(),
          JSON.stringify(variant)
        );
      }
    });
    
    transaction(variants);
  }
  
  upsertSourceCollection(collection) {
    const kind = collection.ruleSet ? 'smart' : 'custom';
    
    // Check if exists
    const existing = this.db.prepare(`
      SELECT source_gid FROM source_collections WHERE source_gid = ?
    `).get(collection.id);
    
    this.db.prepare(`
      INSERT OR REPLACE INTO source_collections (source_gid, handle, kind, updated_at, json)
      VALUES (?, ?, ?, ?, ?)
    `).run(collection.id, collection.handle, kind, collection.updatedAt, JSON.stringify(collection));
    
    return existing ? 'updated' : 'created';
  }
  
  upsertSourceMetaobject(metaobject) {
    // Check if exists
    const existing = this.db.prepare(`
      SELECT source_gid FROM source_metaobjects WHERE source_gid = ?
    `).get(metaobject.id);
    
    this.db.prepare(`
      INSERT OR REPLACE INTO source_metaobjects (source_gid, type, handle, updated_at, json)
      VALUES (?, ?, ?, ?, ?)
    `).run(metaobject.id, metaobject.type, metaobject.handle, metaobject.updatedAt, JSON.stringify(metaobject));
    
    return existing ? 'updated' : 'created';
  }
  
  upsertSourceMetafieldDefinition(definition) {
    // Check if exists
    const existing = this.db.prepare(`
      SELECT source_gid FROM source_metafield_definitions WHERE source_gid = ?
    `).get(definition.id);
    
    this.db.prepare(`
      INSERT OR REPLACE INTO source_metafield_definitions 
      (source_gid, namespace, key, name, owner_type, type, description, validation_status, json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      definition.id,
      definition.namespace,
      definition.key,
      definition.name,
      definition.ownerType,
      definition.type.name,
      definition.description,
      definition.validationStatus,
      JSON.stringify(definition)
    );
    
    return existing ? 'updated' : 'created';
  }
  
  upsertSourceMetaobjectDefinition(definition) {
    // Check if exists
    const existing = this.db.prepare(`
      SELECT type FROM source_metaobject_definitions WHERE type = ?
    `).get(definition.type);
    
    this.db.prepare(`
      INSERT OR REPLACE INTO source_metaobject_definitions 
      (type, name, description, access, json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      definition.type,
      definition.name,
      definition.description || null,
      definition.access ? JSON.stringify(definition.access) : null,
      JSON.stringify(definition)
    );
    
    return existing ? 'updated' : 'created';
  }
  
  getSourceMetafieldDefinitions() {
    return this.db.prepare(`
      SELECT * FROM source_metafield_definitions
    `).all().map(row => JSON.parse(row.json));
  }
  
  getSourceMetaobjectDefinitions() {
    return this.db.prepare(`
      SELECT * FROM source_metaobject_definitions
    `).all().map(row => JSON.parse(row.json));
  }
  
  upsertSourceMetafields(metafields, ownerGid) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO source_metafields (owner_gid, ns, key, type, updated_at, value_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    const transaction = this.db.transaction((metafields) => {
      for (const metafield of metafields) {
        stmt.run(
          ownerGid,
          metafield.namespace,
          metafield.key,
          metafield.type,
          metafield.updatedAt || new Date().toISOString(),
          JSON.stringify(metafield.value)
        );
      }
    });
    
    transaction(metafields);
  }
  
  getSourceProduct(handle) {
    const row = this.db.prepare(`
      SELECT json FROM source_products WHERE handle = ?
    `).get(handle);
    return row ? JSON.parse(row.json) : null;
  }
  
  getSourceProductById(gid) {
    const row = this.db.prepare(`
      SELECT json FROM source_products WHERE source_gid = ?
    `).get(gid);
    return row ? JSON.parse(row.json) : null;
  }
  
  getSourceCollection(handle) {
    const row = this.db.prepare(`
      SELECT json FROM source_collections WHERE handle = ?
    `).get(handle);
    return row ? JSON.parse(row.json) : null;
  }
  
  getSourceCollectionById(gid) {
    const row = this.db.prepare(`
      SELECT json FROM source_collections WHERE source_gid = ?
    `).get(gid);
    return row ? JSON.parse(row.json) : null;
  }
  
  getSourceMetaobject(type, handle) {
    const row = this.db.prepare(`
      SELECT json FROM source_metaobjects WHERE type = ? AND handle = ?
    `).get(type, handle);
    return row ? JSON.parse(row.json) : null;
  }
  
  getSourceMetaobjects() {
    const rows = this.db.prepare(`
      SELECT json FROM source_metaobjects
      ORDER BY type, updated_at, handle
    `).all();
    return rows.map(row => JSON.parse(row.json));
  }
  
  getCollectionsAfter(updatedAt, limit = 100) {
    // If updatedAt is null or empty string, get all collections from the beginning
    const query = updatedAt ? 
      `SELECT * FROM source_collections 
       WHERE updated_at > ? 
       ORDER BY updated_at ASC 
       LIMIT ?` :
      `SELECT * FROM source_collections 
       ORDER BY updated_at ASC 
       LIMIT ?`;
    
    const params = updatedAt ? [updatedAt, limit] : [limit];
    
    return this.db.prepare(query).all(...params).map(row => ({
      ...JSON.parse(row.json),
      source_gid: row.source_gid,
      handle: row.handle,
      kind: row.kind,
      updated_at: row.updated_at
    }));
  }
  
  setLocation(location) {
    // Check if exists
    const existing = this.db.prepare(`
      SELECT source_gid FROM source_locations WHERE source_gid = ?
    `).get(location.id);
    
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO source_locations (source_gid, name, updated_at, json)
      VALUES (?, ?, ?, ?)
    `);
    
    stmt.run(
      location.id,
      location.name,
      location.updatedAt || new Date().toISOString(),
      JSON.stringify(location)
    );
    
    return existing ? 'updated' : 'created';
  }
  
  getLocationsAfter(updatedAt, limit = 100) {
    // If updatedAt is null or empty string, get all locations from the beginning
    const query = updatedAt ? 
      `SELECT * FROM source_locations 
       WHERE updated_at > ? 
       ORDER BY updated_at ASC 
       LIMIT ?` :
      `SELECT * FROM source_locations 
       ORDER BY updated_at ASC 
       LIMIT ?`;
    
    const params = updatedAt ? [updatedAt, limit] : [limit];
    
    return this.db.prepare(query).all(...params).map(row => ({  
      ...JSON.parse(row.json),
      source_gid: row.source_gid,
      name: row.name,
      updated_at: row.updated_at
    }));
  }
  
  getProductsAfter(updatedAt, limit = 100) {
    // If updatedAt is null or empty string, get all products from the beginning
    const query = updatedAt ? 
      `SELECT * FROM source_products 
       WHERE updated_at > ? 
       ORDER BY updated_at ASC 
       LIMIT ?` :
      `SELECT * FROM source_products 
       ORDER BY updated_at ASC 
       LIMIT ?`;
    
    const params = updatedAt ? [updatedAt, limit] : [limit];
    
    return this.db.prepare(query).all(...params).map(row => ({
      ...JSON.parse(row.json),
      source_gid: row.source_gid,
      handle: row.handle,
      updated_at: row.updated_at
    }));
  }
  
  getVariantsByProductGid(productGid) {
    return this.db.prepare(`
      SELECT * FROM source_variants 
      WHERE product_gid = ? 
      ORDER BY position ASC
    `).all(productGid).map(row => JSON.parse(row.json));
  }
  
  getSourceVariantWithProduct(variantGid) {
    const result = this.db.prepare(`
      SELECT 
        v.*,
        p.handle as product_handle
      FROM source_variants v
      JOIN source_products p ON v.product_gid = p.source_gid
      WHERE v.source_gid = ?
    `).get(variantGid);
    
    if (result) {
      const variantData = JSON.parse(result.json);
      return {
        ...variantData,
        product_handle: result.product_handle,
        opt1: result.opt1,
        opt2: result.opt2,
        opt3: result.opt3
      };
    }
    return null;
  }
  
  getMetafieldsByOwnerGid(ownerGid) {
    return this.db.prepare(`
      SELECT * FROM source_metafields 
      WHERE owner_gid = ?
    `).all(ownerGid).map(row => ({
      namespace: row.ns,
      key: row.key,
      type: row.type,
      value: row.value_json
    }));
  }
  
  upsertSourceFile(file) {
    this.db.prepare(`
      INSERT OR REPLACE INTO source_files (
        source_gid, owner_gid, owner_type, field_key, 
        url, mime_type, size, width, height, alt, created_at, json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      file.gid,
      file.ownerGid,
      file.ownerType,
      file.fieldKey || null,
      file.url || null,
      file.mimeType || null,
      file.size || null,
      file.width || null,
      file.height || null,
      file.alt || null,
      file.createdAt || null,
      file.json || JSON.stringify(file)
    );
  }
  
  getSourceFiles(ownerGid) {
    const rows = this.db.prepare(`
      SELECT json FROM source_files WHERE owner_gid = ?
    `).all(ownerGid);
    return rows.map(row => JSON.parse(row.json));
  }
  
  
  setSetting(key, value) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO settings (key, value, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
    `);
    stmt.run(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  
  getSetting(key, defaultValue = null) {
    const row = this.db.prepare(`
      SELECT value FROM settings WHERE key = ?
    `).get(key);
    
    if (!row) return defaultValue;
    
    try {
      return JSON.parse(row.value);
    } catch {
      return row.value;
    }
  }
  
  getSettings(prefix) {
    const query = prefix 
      ? `SELECT key, value FROM settings WHERE key LIKE ?`
      : `SELECT key, value FROM settings`;
    
    const stmt = prefix ? this.db.prepare(query) : this.db.prepare(query);
    const rows = prefix ? stmt.all(`${prefix}%`) : stmt.all();
    
    const settings = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }
    return settings;
  }
  
  deleteSetting(key) {
    const stmt = this.db.prepare(`DELETE FROM settings WHERE key = ?`);
    return stmt.run(key).changes > 0;
  }
  
  // Deferred references methods
  saveDeferredReference(entityType, entityGid, fieldPath, referenceType, sourceReferenceGid, metadata = null) {
    const stmt = this.db.prepare(`
      INSERT INTO deferred_references (entity_type, entity_gid, field_path, reference_type, source_reference_gid, metadata)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    return stmt.run(entityType, entityGid, fieldPath, referenceType, sourceReferenceGid, metadata ? JSON.stringify(metadata) : null);
  }
  
  getDeferredReferences() {
    const stmt = this.db.prepare(`
      SELECT * FROM deferred_references
      ORDER BY created_at ASC
    `);
    return stmt.all();
  }
  
  getDeferredReferencesByEntity(entityGid) {
    const stmt = this.db.prepare(`
      SELECT * FROM deferred_references
      WHERE entity_gid = ?
    `);
    return stmt.all(entityGid);
  }
  
  deleteDeferredReference(id) {
    const stmt = this.db.prepare(`
      DELETE FROM deferred_references WHERE id = ?
    `);
    return stmt.run(id).changes > 0;
  }
  
  clearDeferredReferences() {
    const stmt = this.db.prepare(`DELETE FROM deferred_references`);
    return stmt.run().changes;
  }
  
  close() {
    this.db.close();
  }
}