import chalk from 'chalk';

/**
 * Extracts all types of references from metafields and metaobject fields
 * Handles: file_reference, product_reference, collection_reference, metaobject_reference, page_reference, etc.
 */
export class ReferenceExtractor {
  constructor(database) {
    this.db = database;
  }
  
  /**
   * Extract all references from metaobject fields
   */
  extractFromMetaobjectFields(metaobject, fields) {
    const references = [];
    
    if (!fields || !Array.isArray(fields)) return references;
    
    for (const field of fields) {
      const refs = this.extractReferencesFromField(field, metaobject.id, 'metaobject');
      references.push(...refs);
    }
    
    return references;
  }
  
  /**
   * Extract all references from a metafield
   */
  extractFromMetafield(ownerGid, metafield) {
    const field = {
      key: `${metafield.namespace}.${metafield.key}`,
      type: metafield.type,
      value: metafield.value
    };
    
    return this.extractReferencesFromField(field, ownerGid, this.getOwnerTypeFromGid(ownerGid));
  }
  
  /**
   * Extract references from any field based on its type
   */
  extractReferencesFromField(field, ownerGid, ownerType) {
    const references = [];
    
    if (!field.type || !field.value) return references;
    
    // Handle single reference types
    if (this.isReferenceType(field.type)) {
      const refType = this.getReferenceType(field.type);
      const refGid = this.parseReference(field.value);
      
      if (refGid) {
        references.push({
          type: refType,
          gid: refGid,
          ownerGid: ownerGid,
          ownerType: ownerType,
          fieldKey: field.key,
          fieldType: field.type,
          value: field.value
        });
      }
    }
    
    // Handle list reference types
    if (this.isListReferenceType(field.type)) {
      const refType = this.getReferenceType(field.type);
      const refGids = this.parseListReference(field.value);
      
      for (const refGid of refGids) {
        references.push({
          type: refType,
          gid: refGid,
          ownerGid: ownerGid,
          ownerType: ownerType,
          fieldKey: field.key,
          fieldType: field.type,
          value: field.value
        });
      }
    }
    
    // Handle mixed reference type
    if (field.type === 'mixed_reference' || field.type === 'list.mixed_reference') {
      const refs = this.parseMixedReference(field.value, field.type === 'list.mixed_reference');
      
      for (const ref of refs) {
        references.push({
          type: this.getTypeFromGid(ref),
          gid: ref,
          ownerGid: ownerGid,
          ownerType: ownerType,
          fieldKey: field.key,
          fieldType: field.type,
          value: field.value
        });
      }
    }
    
    return references;
  }
  
  /**
   * Check if a field type is a reference type
   */
  isReferenceType(type) {
    return type && (
      type.endsWith('_reference') && 
      !type.startsWith('list.')
    );
  }
  
  /**
   * Check if a field type is a list reference type
   */
  isListReferenceType(type) {
    return type && type.startsWith('list.') && type.endsWith('_reference');
  }
  
  /**
   * Get the reference type from a field type
   */
  getReferenceType(fieldType) {
    // Remove 'list.' prefix if present
    let type = fieldType.startsWith('list.') ? fieldType.substring(5) : fieldType;
    
    // Remove '_reference' suffix
    type = type.replace('_reference', '');
    
    // Handle special cases
    if (type === 'file') return 'file';
    if (type === 'product') return 'product';
    if (type === 'collection') return 'collection';
    if (type === 'metaobject') return 'metaobject';
    if (type === 'page') return 'page';
    if (type === 'variant') return 'variant';
    
    return type;
  }
  
  /**
   * Parse a single reference value to extract GID
   */
  parseReference(value) {
    if (!value) return null;
    
    // Value can be a string GID or a JSON string containing the GID
    if (typeof value === 'string') {
      // Direct GID
      if (value.startsWith('gid://')) {
        return value;
      }
      
      // Try parsing as JSON
      try {
        const parsed = JSON.parse(value);
        if (parsed.id && parsed.id.startsWith('gid://')) {
          return parsed.id;
        }
        if (typeof parsed === 'string' && parsed.startsWith('gid://')) {
          return parsed;
        }
      } catch (e) {
        // Not JSON, might be a different format
      }
    }
    
    return null;
  }
  
  /**
   * Parse a list reference value to extract GIDs
   */
  parseListReference(value) {
    const gids = [];
    
    if (!value) return gids;
    
    try {
      // Value should be a JSON array
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.startsWith('gid://')) {
            gids.push(item);
          } else if (item && item.id && item.id.startsWith('gid://')) {
            gids.push(item.id);
          }
        }
      }
    } catch (e) {
      console.warn(chalk.yellow(`  Warning: Could not parse list reference value`));
    }
    
    return gids;
  }
  
  /**
   * Parse mixed reference values
   */
  parseMixedReference(value, isList = false) {
    if (isList) {
      return this.parseListReference(value);
    } else {
      const gid = this.parseReference(value);
      return gid ? [gid] : [];
    }
  }
  
  /**
   * Determine type from GID
   */
  getTypeFromGid(gid) {
    if (!gid) return 'unknown';
    
    if (gid.includes('/Product/')) return 'product';
    if (gid.includes('/Collection/')) return 'collection';
    if (gid.includes('/Metaobject/')) return 'metaobject';
    if (gid.includes('/MediaImage/')) return 'file';
    if (gid.includes('/Video/')) return 'file';
    if (gid.includes('/GenericFile/')) return 'file';
    if (gid.includes('/Page/')) return 'page';
    if (gid.includes('/ProductVariant/')) return 'variant';
    
    return 'unknown';
  }
  
  /**
   * Determine owner type from GID
   */
  getOwnerTypeFromGid(gid) {
    if (gid.includes('/Product/')) return 'product';
    if (gid.includes('/Collection/')) return 'collection';
    if (gid.includes('/Metaobject/')) return 'metaobject';
    return 'unknown';
  }
  
  /**
   * Store extracted references in database
   * For now, we only store file references in the source_files table
   * Other references are tracked through id_maps during sync
   */
  async storeReferences(references) {
    let fileCount = 0;
    let otherCount = 0;
    
    for (const ref of references) {
      if (ref.type === 'file') {
        try {
          // Store file references in source_files table
          this.db.upsertSourceFile({
            gid: ref.gid,
            ownerGid: ref.ownerGid,
            ownerType: ref.ownerType,
            fieldKey: ref.fieldKey,
            // Additional fields would be populated from API call
            url: null,
            mimeType: null,
            size: null,
            width: null,
            height: null,
            alt: null,
            createdAt: new Date().toISOString()
          });
          fileCount++;
        } catch (error) {
          console.warn(chalk.yellow(`  Warning: Could not store file ${ref.gid}: ${error.message}`));
        }
      } else {
        // For other reference types, we'll track them during the sync phase
        // through the id_maps table
        otherCount++;
      }
    }
    
    return { fileCount, otherCount };
  }
}