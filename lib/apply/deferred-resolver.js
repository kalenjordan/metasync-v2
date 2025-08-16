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
          
          // Handle nested field paths (e.g., "fields.product")
          if (fieldPath.includes('.')) {
            const parts = fieldPath.split('.');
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

          // Delete the deferred reference
          this.db.deleteDeferredReference(ref.id);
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
      await this.updateEntity(entityType, entityGid, updates, verbose);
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
        if (Array.isArray(value)) {
          // List reference
          fields.push({
            key,
            value: JSON.stringify(value)
          });
        } else {
          // Single reference
          fields.push({
            key,
            value: typeof value === 'string' ? value : JSON.stringify(value)
          });
        }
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
      for (const [key, value] of Object.entries(updates.metafields)) {
        const [namespace, fieldKey] = key.split('.');
        metafields.push({
          namespace,
          key: fieldKey,
          value: typeof value === 'string' ? value : JSON.stringify(value)
        });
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