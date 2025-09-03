import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { ReferenceResolver } from '../utils/reference-resolver.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { handleError } from '../utils/error-handler.js';
import { SyncError } from '../utils/error-types.js';

export class DeferredResolver extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'deferred_references');
    this.referenceResolver = new ReferenceResolver(database, targetClient);
  }

  async resolveDeferred(verbose = false) {
    const startTime = Date.now();
    
    if (verbose) {
      console.log('\n' + chalk.bold('  Phase 3: Deferred Resolution') + chalk.gray(' (Cross-references)'));
    }

    // Get all deferred references
    const deferredRefs = this.db.getDeferredReferences();
    
    if (deferredRefs.length === 0) {
      if (verbose) {
        console.log(chalk.gray('    No deferred references to resolve'));
      }
      return {
        resolved: 0,
        failed: 0,
        duration: Date.now() - startTime
      };
    }

    if (verbose) {
      console.log(chalk.gray(`    Found ${deferredRefs.length} deferred references to resolve`));
    }

    // Group by entity for batch updates
    const entitiesByType = new Map();
    
    for (const ref of deferredRefs) {
      if (!entitiesByType.has(ref.entity_type)) {
        entitiesByType.set(ref.entity_type, new Map());
      }
      const entities = entitiesByType.get(ref.entity_type);
      
      if (!entities.has(ref.entity_gid)) {
        entities.set(ref.entity_gid, []);
      }
      entities.get(ref.entity_gid).push(ref);
    }

    let resolved = 0;
    let failed = 0;

    // Process each entity type
    for (const [entityType, entities] of entitiesByType) {
      if (verbose) {
        console.log(chalk.gray(`    Processing ${entityType} references...`));
      }

      for (const [entityGid, refs] of entities) {
        if (verbose) {
          console.log(chalk.gray(`      Processing ${entityType} entity: ${entityGid} (${refs.length} references)`));
          // Show field path breakdown for debugging
          const fieldPaths = refs.reduce((acc, ref) => {
            acc[ref.field_path] = (acc[ref.field_path] || 0) + 1;
            return acc;
          }, {});
          for (const [fieldPath, count] of Object.entries(fieldPaths)) {
            console.log(chalk.gray(`        Field ${fieldPath}: ${count} references`));
          }
        }
        try {
          const result = await this.resolveEntityReferences(entityType, entityGid, refs, verbose);
          resolved += result.resolved;
          failed += result.failed;
        } catch (error) {
          failed += refs.length;
          if (verbose) {
            console.log(chalk.red(`      Failed to update ${entityType} ${entityGid}: ${error.message}`));
          }
        }
      }
    }

    if (verbose) {
      console.log(chalk.green(`    ✓ Resolved ${resolved} references, ${failed} failed`));
    }

    return {
      resolved,
      failed,
      duration: Date.now() - startTime
    };
  }

  async resolveEntityReferences(entityType, entityGid, refs, verbose) {
    let resolved = 0;
    let failed = 0;
    const updates = {};
    const resolvedRefIds = [];

    // Try to resolve each reference
    for (const ref of refs) {
      try {
        // Try to resolve without deferring this time
        const targetGid = await this.referenceResolver.resolve(
          ref.source_reference_gid,
          JSON.parse(ref.metadata || '{}'),
          { deferIfMissing: false }
        );

        if (targetGid) {
          // Build the update path
          const fieldPath = ref.field_path;
          const metadata = JSON.parse(ref.metadata || '{}');
          
          // Handle nested field paths (e.g., "fields.product" or "metafields.namespace.key")
          if (fieldPath.includes('.')) {
            const parts = fieldPath.split('.');
            
            // Special handling for metafields
            if (parts[0] === 'metafields' && parts.length === 3) {
              // This is a metafield reference: metafields.namespace.key
              if (!updates.metafields) {
                updates.metafields = {};
              }
              const metafieldKey = `${parts[1]}.${parts[2]}`;
              
              // Include type from metadata for metafields
              if (ref.reference_type.startsWith('list.')) {
                if (!updates.metafields[metafieldKey]) {
                  updates.metafields[metafieldKey] = {
                    value: [],
                    type: metadata.metafieldType || ref.reference_type
                  };
                }
                updates.metafields[metafieldKey].value.push(targetGid);
              } else {
                updates.metafields[metafieldKey] = {
                  value: targetGid,
                  type: metadata.metafieldType || ref.reference_type
                };
              }
            } else {
              // Regular nested field path
              let current = updates;
              
              for (let i = 0; i < parts.length - 1; i++) {
                if (!current[parts[i]]) {
                  current[parts[i]] = {};
                }
                current = current[parts[i]];
              }
              
              // Handle list references
              const lastPart = parts[parts.length - 1];
              if (ref.reference_type.startsWith('list.')) {
                if (!current[lastPart]) {
                  current[lastPart] = [];
                }
                current[lastPart].push(targetGid);
              } else {
                current[lastPart] = targetGid;
              }
            }
          } else {
            // Simple field path
            if (ref.reference_type.startsWith('list.')) {
              if (!updates[fieldPath]) {
                updates[fieldPath] = [];
              }
              updates[fieldPath].push(targetGid);
            } else {
              updates[fieldPath] = targetGid;
            }
          }

          // Track resolved reference ID for deletion after successful update
          resolvedRefIds.push(ref.id);
          resolved++;
          
          if (verbose) {
            console.log(chalk.gray(`      Resolved ${ref.reference_type} reference for ${fieldPath}`));
          }
        }
      } catch (error) {
        failed++;
        if (verbose) {
          console.log(chalk.yellow(`      Could not resolve ${ref.reference_type} reference: ${error.message}`));
        }
      }
    }

    // Apply updates if any references were resolved
    if (Object.keys(updates).length > 0) {
      if (verbose) {
        console.log(chalk.gray(`        Updates object:`));
        console.log(chalk.gray(`          ${JSON.stringify(updates, null, 10)}`));
      }
      try {
        await this.updateEntity(entityType, entityGid, updates, verbose);
        
        // Only delete deferred references after successful update
        for (const refId of resolvedRefIds) {
          this.db.deleteDeferredReference(refId);
        }
      } catch (error) {
        // If update fails, don't delete deferred references so they can be retried
        throw error;
      }
    }

    return { resolved, failed };
  }

  async updateEntity(entityType, entityGid, updates, verbose) {
    // Map entity types to their update mutations
    const mutations = {
      metaobject: this.buildMetaobjectUpdate,
      product: this.buildProductUpdate
    };

    const buildMutation = mutations[entityType];
    if (!buildMutation) {
      throw new SyncError(`Unsupported entity type for deferred updates: ${entityType}`);
    }

    const { mutation, variables } = buildMutation.call(this, entityGid, updates);

    try {
      const response = await this.executeMutation(mutation, variables, {
        operation: `UPDATE_${entityType.toUpperCase()}_REFERENCES`,
        resource: { id: entityGid, updates }
      });

      if (verbose) {
        console.log(chalk.gray(`      Updated ${entityType} ${entityGid}`));
      }

      return response;
    } catch (error) {
      handleError(error, `UPDATE_${entityType.toUpperCase()}_REFERENCES`, { id: entityGid, updates }, false);
      throw error;
    }
  }

  buildMetaobjectUpdate(entityGid, updates) {
    // Convert updates to metaobject field format
    const fields = [];
    
    if (updates.fields) {
      for (const [key, value] of Object.entries(updates.fields)) {
        // All reference fields need to be JSON stringified
        // Single references are strings like "gid://shopify/Product/123"
        // List references are arrays like ["gid://shopify/Product/123", "gid://shopify/Product/456"]
        fields.push({
          key,
          value: JSON.stringify(value)
        });
      }
    }

    const mutation = GraphQLBuilder.buildMutation(
      'UpdateMetaobject',
      {
        id: 'ID!',
        metaobject: 'MetaobjectUpdateInput!'
      },
      `metaobjectUpdate(id: $id, metaobject: $metaobject) {
        metaobject {
          id
          handle
        }
        ${GraphQLBuilder.userErrorsFragment()}
      }`
    );

    return {
      mutation,
      variables: {
        id: entityGid,
        metaobject: {
          fields
        }
      }
    };
  }

  buildProductUpdate(entityGid, updates) {
    // Build product update mutation for metafields
    const metafields = [];
    
    if (updates.metafields) {
      for (const [key, data] of Object.entries(updates.metafields)) {
        const [namespace, fieldKey] = key.split('.');
        
        // data should be an object with value and type
        if (typeof data === 'object' && data.value !== undefined && data.type) {
          metafields.push({
            namespace,
            key: fieldKey,
            value: typeof data.value === 'string' ? data.value : JSON.stringify(data.value),
            type: data.type
          });
        } else {
          // Fallback for legacy format (shouldn't happen with new code)
          console.warn(`Missing type for metafield ${namespace}.${fieldKey}`);
        }
      }
    }

    const mutation = GraphQLBuilder.buildMutation(
      'UpdateProduct',
      {
        input: 'ProductInput!'
      },
      `productUpdate(input: $input) {
        product {
          id
          handle
        }
        ${GraphQLBuilder.userErrorsFragment()}
      }`
    );

    return {
      mutation,
      variables: {
        input: {
          id: entityGid,
          metafields
        }
      }
    };
  }
}