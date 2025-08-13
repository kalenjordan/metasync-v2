import chalk from 'chalk';
import { SyncError } from './error-types.js';

export class ReferenceMapper {
  constructor(database, verbose = false) {
    this.db = database;
    this.verbose = verbose;
    this.notices = [];
  }
  
  getNotices() {
    return [...new Set(this.notices)]; // Return unique notices
  }
  
  mapGidReference(sourceGid, metafield = null, productHandle = null) {
    if (!sourceGid || !sourceGid.includes('gid://shopify/')) {
      return sourceGid;
    }
    
    const gidMatch = sourceGid.match(/gid:\/\/shopify\/(\w+)\/(\d+)/);
    if (!gidMatch) return sourceGid;
    
    const resourceType = gidMatch[1];
    
    // Map based on resource type
    switch (resourceType) {
      case 'Collection':
        return this.mapSimpleReference('collection', sourceGid);
        
      case 'Product':
        return this.mapSimpleReference('product', sourceGid);
        
      case 'Metaobject':
        return this.mapSimpleReference('metaobject', sourceGid);
        
      case 'MediaImage':
      case 'File':
        return this.mapSimpleReference('file', sourceGid);
        
      case 'ProductVariant':
        return this.mapVariantReference(sourceGid, metafield, productHandle);
        
      case 'Company':
        // Companies cannot be mapped between stores
        this.notices.push('Company reference metafields skipped (not yet implemented)');
        if (this.verbose) {
          console.log(chalk.yellow(`    Skipping Company reference (cannot be mapped between stores)`));
        }
        return null;
        
      default:
        // Unknown reference type
        if (this.verbose) {
          console.log(chalk.yellow(`    Skipping ${resourceType} reference (type not supported)`));
        }
        return null;
    }
  }
  
  mapSimpleReference(resourceType, sourceGid) {
    const mapping = this.db.getIdMap(resourceType, sourceGid);
    
    if (mapping?.target_gid) {
      if (this.verbose) {
        console.log(chalk.gray(`      Mapped ${resourceType}: ${sourceGid} → ${mapping.target_gid}`));
      }
      return mapping.target_gid;
    }
    
    if (this.verbose) {
      console.log(chalk.yellow(`      Warning: ${resourceType} ${sourceGid} not found in target`));
    }
    return sourceGid; // Return original if no mapping found
  }
  
  mapVariantReference(sourceGid, metafield = null, productHandle = null) {
    // First try direct mapping
    let mapping = this.db.getIdMap('variant', sourceGid);
    
    // If no direct mapping, try composite key
    if (!mapping) {
      const sourceVariant = this.db.getSourceVariantWithProduct(sourceGid);
      if (sourceVariant) {
        const opts = sourceVariant.selectedOptions || [];
        const compositeKey = `${sourceVariant.product_handle}::${opts[0]?.value || ''}::${opts[1]?.value || ''}::${opts[2]?.value || ''}`;
        
        const auxMapping = this.db.db.prepare(`
          SELECT * FROM id_maps 
          WHERE resource_type = 'variant' AND aux_key = ?
        `).get(compositeKey);
        
        if (auxMapping) {
          // Cache the mapping for future use
          this.db.setIdMap('variant', sourceGid, auxMapping.target_gid, compositeKey);
          mapping = auxMapping;
          if (this.verbose) {
            console.log(chalk.gray(`    Found variant mapping via composite key`));
          }
        }
      }
    }
    
    if (mapping?.target_gid) {
      if (this.verbose) {
        console.log(chalk.gray(`      Mapped variant: ${sourceGid} → ${mapping.target_gid}`));
      }
      return mapping.target_gid;
    }
    
    // Variant not found - this is an error
    const errorDetails = {
      sourceVariantGid: sourceGid,
      productHandle: productHandle
    };
    
    if (metafield) {
      errorDetails.metafield = `${metafield.namespace}.${metafield.key}`;
      errorDetails.message = `The variant ${sourceGid} referenced in metafield ${metafield.namespace}.${metafield.key} does not exist in the target store`;
    } else {
      errorDetails.message = `The variant ${sourceGid} does not exist in the target store`;
    }
    
    throw new SyncError('Variant reference not found in target store', errorDetails);
  }
  
  mapListReferences(jsonValue, metafield = null, productHandle = null) {
    try {
      const refs = JSON.parse(jsonValue);
      if (!Array.isArray(refs)) return jsonValue;
      
      const mappedRefs = refs.map(ref => {
        try {
          const mapped = this.mapGidReference(ref, metafield, productHandle);
          return mapped !== null ? mapped : undefined;
        } catch (error) {
          // Re-throw variant errors
          if (error.message.includes('Variant reference')) {
            throw error;
          }
          // Skip other unmappable references
          return undefined;
        }
      }).filter(ref => ref !== undefined);
      
      return JSON.stringify(mappedRefs);
    } catch (error) {
      if (error instanceof SyntaxError) {
        // Not valid JSON, return as-is
        return jsonValue;
      }
      throw error;
    }
  }
}