import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { handleError, SyncError } from '../utils/error-handler.js';

const GET_METAOBJECT_DEFINITIONS = `
  query GetMetaobjectDefinitions($first: Int!) {
    metaobjectDefinitions(first: $first) {
      edges {
        node {
          type
          name
        }
      }
    }
  }
`;

const CREATE_METAOBJECT_DEFINITION = `
  mutation CreateMetaobjectDefinition($definition: MetaobjectDefinitionCreateInput!) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition {
        id
        type
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_METAOBJECT_DEFINITION = `
  mutation UpdateMetaobjectDefinition($id: ID!, $definition: MetaobjectDefinitionUpdateInput!) {
    metaobjectDefinitionUpdate(id: $id, definition: $definition) {
      metaobjectDefinition {
        id
        type
        name
        description
        fieldDefinitions {
          key
          name
          description
          required
          type {
            name
            category
          }
          validations {
            name
            value
          }
        }
        access {
          admin
          storefront
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export class MetaobjectDefinitionsApply extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'metaobject definitions');
  }
  
  // Compare two field definitions for differences
  compareFieldDefinitions(sourceFields, targetFields) {
    if (!sourceFields && !targetFields) return false;
    if (!sourceFields || !targetFields) return true;
    if (sourceFields.length !== targetFields.length) return true;
    
    // Create maps for easier comparison
    const sourceFieldMap = new Map(sourceFields.map(f => [f.key, f]));
    const targetFieldMap = new Map(targetFields.map(f => [f.key, f]));
    
    // Check if all source fields exist in target with same properties
    for (const [key, sourceField] of sourceFieldMap) {
      const targetField = targetFieldMap.get(key);
      if (!targetField) return true; // Field missing in target
      
      // Compare basic properties
      if (sourceField.name !== targetField.name ||
          sourceField.description !== targetField.description ||
          sourceField.required !== targetField.required ||
          sourceField.type?.name !== targetField.type?.name) {
        return true;
      }
      
      // Compare validations
      const sourceValidations = sourceField.validations || [];
      const targetValidations = targetField.validations || [];
      if (sourceValidations.length !== targetValidations.length) return true;
      
      const sourceValidationMap = new Map(sourceValidations.map(v => [v.name, v.value]));
      const targetValidationMap = new Map(targetValidations.map(v => [v.name, v.value]));
      
      for (const [valName, valValue] of sourceValidationMap) {
        if (targetValidationMap.get(valName) !== valValue) return true;
      }
    }
    
    // Check if target has extra fields not in source
    for (const key of targetFieldMap.keys()) {
      if (!sourceFieldMap.has(key)) return true;
    }
    
    return false; // No differences found
  }

  // Compare two definitions to see if update is needed
  compareDefinitions(sourceDefinition, targetDefinition) {
    if (!targetDefinition) return true; // Target doesn't exist, needs creation
    
    // Compare basic properties
    if (sourceDefinition.name !== targetDefinition.name ||
        sourceDefinition.description !== targetDefinition.description) {
      return true;
    }
    
    // Compare access settings
    if (sourceDefinition.access?.admin !== targetDefinition.access?.admin ||
        sourceDefinition.access?.storefront !== targetDefinition.access?.storefront) {
      return true;
    }
    
    // Compare field definitions
    return this.compareFieldDefinitions(sourceDefinition.fieldDefinitions, targetDefinition.fieldDefinitions);
  }

  // Check if definition is already processed or exists
  checkDefinitionStatus(definition, appliedDefinitions, existingDefinitions, targetDefinitionsMap) {
    if (appliedDefinitions.has(definition.type)) {
      return { shouldSkip: true, result: { success: true, created: false, updated: false } };
    }
    
    const targetDefinition = targetDefinitionsMap?.get(definition.type);
    if (targetDefinition) {
      // Compare to see if update is needed
      const needsUpdate = this.compareDefinitions(definition, targetDefinition);
      if (!needsUpdate) {
        appliedDefinitions.add(definition.type);
        return { shouldSkip: true, result: { success: true, created: false, updated: false, skipped: true, skipReason: 'no_changes' } };
      }
      // Needs update - don't skip
      return { shouldSkip: false, needsUpdate: true, targetDefinition };
    }
    
    return { shouldSkip: false, needsUpdate: false };
  }

  // Find dependencies for a definition
  findDependencies(definition, allDefinitions) {
    const dependencies = [];
    
    if (definition.fieldDefinitions) {
      for (const field of definition.fieldDefinitions) {
        if (field.validations) {
          for (const validation of field.validations) {
            if (validation.name === 'metaobject_definition_id' && validation.value) {
              const dependencyDef = allDefinitions.find(def => def.id === validation.value);
              if (dependencyDef) {
                dependencies.push(dependencyDef);
              }
            }
          }
        }
      }
    }
    
    return dependencies;
  }

  // Recursively apply dependencies
  async resolveDependencies(dependencies, allDefinitions, appliedDefinitions, existingDefinitions, targetDefinitionsMap, gidMapping, verbose) {
    for (const dependencyDef of dependencies) {
      if (!appliedDefinitions.has(dependencyDef.type)) {
        if (verbose) {
          console.log(chalk.yellow(`      → Dependency needed: ${dependencyDef.name} (${dependencyDef.type})`));
        }
        
        const depResult = await this.applyMetaobjectDefinitionWithDependencies(
          dependencyDef, allDefinitions, appliedDefinitions, existingDefinitions, targetDefinitionsMap, gidMapping, verbose
        );
        
        if (!depResult.success) {
          console.log(chalk.red(`\n❌ Failed to create dependency: ${dependencyDef.type}`));
          return { success: false, error: `Dependency ${dependencyDef.type} failed` };
        }
      }
    }
    return { success: true };
  }

  // Recursively apply metaobject definition and its dependencies
  async applyMetaobjectDefinitionWithDependencies(definition, allDefinitions, appliedDefinitions, existingDefinitions, targetDefinitionsMap, gidMapping, verbose = false) {
    // Check if already processed
    const status = this.checkDefinitionStatus(definition, appliedDefinitions, existingDefinitions, targetDefinitionsMap);
    if (status.shouldSkip) {
      return status.result;
    }
    
    // Log processing info
    if (verbose) {
      const operation = status.needsUpdate ? 'Updating' : 'Creating';
      console.log(chalk.cyan(`    ${operation}: ${definition.name} (${definition.type})`));
      console.log(chalk.gray(`      Source GID: ${definition.id || 'no GID'}`));
    }
    
    // Find and resolve dependencies first
    const dependencies = this.findDependencies(definition, allDefinitions);
    const dependencyResult = await this.resolveDependencies(
      dependencies, allDefinitions, appliedDefinitions, existingDefinitions, targetDefinitionsMap, gidMapping, verbose
    );
    
    if (!dependencyResult.success) {
      return { success: false, created: false, updated: false, error: dependencyResult.error };
    }
    
    // Now apply this definition (create or update)
    if (status.needsUpdate) {
      return await this.updateSingleMetaobjectDefinition(definition, status.targetDefinition, gidMapping, verbose);
    } else {
      return await this.createSingleMetaobjectDefinition(definition, gidMapping, verbose);
    }
  }
  
  // Log verbose debug info for definition creation
  logDefinitionDebugInfo(definition, verbose) {
    if (!verbose) return;
    
    console.log(chalk.blue(`      Creating: ${definition.name} (${definition.type})`));
    console.log(chalk.gray(`        GID: ${definition.id || 'no GID'}`));
    
    if (definition.fieldDefinitions?.length > 0) {
      definition.fieldDefinitions.forEach((field, index) => {
        console.log(chalk.gray(`        Field ${index}: ${field.key} (${field.type?.name || 'unknown type'})`));
        if (field.validations?.length > 0) {
          field.validations.forEach(validation => {
            console.log(chalk.gray(`          Validation: ${validation.name} = ${validation.value}`));
          });
        }
      });
    }
  }

  // Map validation GIDs using the provided mapping
  mapValidationGids(validations, gidMapping, verbose) {
    return validations.map(validation => {
      if (validation.name === 'metaobject_definition_id' && validation.value) {
        const mappedGid = gidMapping.get(validation.value);
        if (mappedGid) {
          if (verbose) {
            console.log(chalk.gray(`        Mapped validation GID: ${validation.value} -> ${mappedGid}`));
          }
          return { name: validation.name, value: mappedGid };
        } else {
          if (verbose) {
            console.log(chalk.yellow(`        Warning: Could not map validation GID: ${validation.value}`));
          }
          return null; // Skip unmappable validations
        }
      }
      return validation;
    }).filter(v => v !== null);
  }

  // Build field definitions with GID mapping
  buildFieldDefinitions(definition, gidMapping, verbose) {
    if (!definition.fieldDefinitions?.length) return undefined;
    
    return definition.fieldDefinitions.map(field => {
      const fieldDef = {
        key: field.key,
        name: field.name,
        description: field.description,
        required: field.required,
        type: field.type.name
      };
      
      if (field.validations?.length > 0) {
        fieldDef.validations = this.mapValidationGids(field.validations, gidMapping, verbose);
      }
      
      return fieldDef;
    });
  }

  // Build update definition input object
  buildUpdateDefinitionInput(sourceDefinition, targetDefinition, gidMapping, verbose) {
    const input = {};
    
    // Update name if different
    if (sourceDefinition.name !== targetDefinition.name) {
      input.name = sourceDefinition.name;
    }
    
    // Update description if different
    if (sourceDefinition.description !== targetDefinition.description) {
      input.description = sourceDefinition.description;
    }
    
    // Update access if different
    if (sourceDefinition.access?.admin !== targetDefinition.access?.admin ||
        sourceDefinition.access?.storefront !== targetDefinition.access?.storefront) {
      input.access = {
        admin: sourceDefinition.access?.admin || 'PUBLIC_READ_WRITE',
        storefront: sourceDefinition.access?.storefront || 'NONE'
      };
    }
    
    // Handle field definitions updates
    const fieldOperations = this.buildFieldOperations(sourceDefinition.fieldDefinitions, targetDefinition.fieldDefinitions, gidMapping, verbose);
    if (fieldOperations.length > 0) {
      input.fieldDefinitions = fieldOperations;
    }
    
    return input;
  }

  // Build field operations for update
  buildFieldOperations(sourceFields = [], targetFields = [], gidMapping, verbose) {
    const operations = [];
    
    // Create maps for easier comparison
    const sourceFieldMap = new Map(sourceFields.map(f => [f.key, f]));
    const targetFieldMap = new Map(targetFields.map(f => [f.key, f]));
    
    // Handle field updates and creations
    for (const [key, sourceField] of sourceFieldMap) {
      const targetField = targetFieldMap.get(key);
      
      if (!targetField) {
        // Create new field
        operations.push({
          create: {
            key: sourceField.key,
            name: sourceField.name,
            description: sourceField.description,
            required: sourceField.required,
            type: sourceField.type.name,
            validations: sourceField.validations ? this.mapValidationGids(sourceField.validations, gidMapping, verbose) : undefined
          }
        });
        if (verbose) {
          console.log(chalk.gray(`        + Adding field: ${sourceField.key}`));
        }
      } else if (this.fieldsNeedUpdate(sourceField, targetField)) {
        // Update existing field
        operations.push({
          update: {
            key: sourceField.key,
            name: sourceField.name,
            description: sourceField.description,
            required: sourceField.required,
            validations: sourceField.validations ? this.mapValidationGids(sourceField.validations, gidMapping, verbose) : undefined
          }
        });
        if (verbose) {
          console.log(chalk.gray(`        ~ Updating field: ${sourceField.key}`));
        }
      }
    }
    
    // Handle field deletions
    for (const [key, targetField] of targetFieldMap) {
      if (!sourceFieldMap.has(key)) {
        operations.push({
          delete: {
            key: targetField.key
          }
        });
        if (verbose) {
          console.log(chalk.gray(`        - Removing field: ${targetField.key}`));
        }
      }
    }
    
    return operations;
  }

  // Check if fields need update
  fieldsNeedUpdate(sourceField, targetField) {
    return sourceField.name !== targetField.name ||
           sourceField.description !== targetField.description ||
           sourceField.required !== targetField.required ||
           JSON.stringify(sourceField.validations || []) !== JSON.stringify(targetField.validations || []);
  }

  // Handle user errors from definition update
  handleUpdateUserErrors(errors, definition, targetDefinition) {
    // Check error types and return appropriate response
    if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
      return { success: true, created: false, updated: false, skipped: true, skipReason: 'access_denied' };
    }
    if (errors.some(e => e.message.includes('Not authorized') && e.message.includes('reserved'))) {
      return { success: true, created: false, updated: true };
    }
    if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
      return { success: true, created: false, updated: false, skipped: true, skipReason: 'missing_dependency' };
    }
    
    // For other errors, throw with context
    const errorMessage = `Failed to update metaobject definition:\n` +
      `  Name: ${definition.name}\n` +
      `  Type: ${definition.type}\n` +
      `  Target ID: ${targetDefinition.id}\n` +
      `\nValidation errors:\n${errors.map(e => `  - ${e.message}${e.field ? ` (field: ${e.field})` : ''}`).join('\n')}`;
    const error = new Error(errorMessage);
    error.operation = 'UPDATE_METAOBJECT_DEFINITION';
    error.resource = definition;
    throw error;
  }

  // Build the complete definition input object
  buildDefinitionInput(definition, gidMapping, verbose) {
    const input = {
      type: definition.type,
      name: definition.name,
      description: definition.description
    };
    
    const fieldDefinitions = this.buildFieldDefinitions(definition, gidMapping, verbose);
    if (fieldDefinitions) {
      input.fieldDefinitions = fieldDefinitions;
    }
    
    if (definition.access) {
      input.access = {
        admin: definition.access.admin || 'PUBLIC_READ_WRITE',
        storefront: definition.access.storefront || 'NONE'
      };
    }
    
    return input;
  }

  // Handle user errors from definition creation
  handleDefinitionUserErrors(errors, definition) {
    // Check error types and return appropriate response
    if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('already been taken'))) {
      return { success: true, created: false, skipped: true, skipReason: 'duplicate' };
    }
    if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
      return { success: true, created: false, skipped: true, skipReason: 'access_denied' };
    }
    if (errors.some(e => e.message.includes('Not authorized') && e.message.includes('reserved'))) {
      return { success: true, created: false, updated: true };
    }
    if (errors.some(e => e.message.includes('Validations must be a valid metaobject definition'))) {
      return { success: true, created: false, skipped: true, skipReason: 'missing_dependency' };
    }
    
    // For other errors, throw with context
    const errorMessage = `Failed to create metaobject definition:\n` +
      `  Name: ${definition.name}\n` +
      `  Type: ${definition.type}\n` +
      `  ID: ${definition.id || 'N/A'}\n` +
      `\nValidation errors:\n${errors.map(e => `  - ${e.message}${e.field ? ` (field: ${e.field})` : ''}`).join('\n')}`;
    const error = new Error(errorMessage);
    error.operation = 'CREATE_METAOBJECT_DEFINITION';
    error.resource = definition;
    throw error;
  }

  // Handle successful definition creation
  handleSuccessfulCreation(result, definition, gidMapping, verbose) {
    if (result.data.metaobjectDefinitionCreate.metaobjectDefinition && definition.id) {
      const newTargetGid = result.data.metaobjectDefinitionCreate.metaobjectDefinition.id;
      if (newTargetGid) {
        gidMapping.set(definition.id, newTargetGid);
        if (verbose) {
          console.log(chalk.green(`        ✓ Created successfully`));
          console.log(chalk.gray(`          Mapped GID: ${definition.id} → ${newTargetGid}`));
        }
      }
    }
    return { success: true, created: true, skipped: false };
  }

  // Update a single metaobject definition
  async updateSingleMetaobjectDefinition(definition, targetDefinition, gidMapping, verbose = false) {
    if (verbose) {
      console.log(chalk.blue(`      Updating: ${definition.name} (${definition.type})`));
      console.log(chalk.gray(`        Target GID: ${targetDefinition.id}`));
    }
    
    try {
      const input = this.buildUpdateDefinitionInput(definition, targetDefinition, gidMapping, verbose);
      
      let result;
      try {
        result = await this.targetClient.request(UPDATE_METAOBJECT_DEFINITION, {
          variables: { 
            id: targetDefinition.id,
            definition: input 
          }
        });
      } catch (error) {
        // Handle reserved type errors
        if (error.message?.includes('Not authorized') && error.message.includes('reserved')) {
          return { success: true, created: false, updated: true };
        }
        
        // Add context to other errors
        const enhancedMessage = `Failed to update metaobject definition:\n` +
          `  Name: ${definition.name}\n` +
          `  Type: ${definition.type}\n` +
          `  Target ID: ${targetDefinition.id}\n` +
          `\n${error.message}`;
        error.message = enhancedMessage;
        throw error;
      }
      
      // Handle user errors
      if (result.data.metaobjectDefinitionUpdate.userErrors.length > 0) {
        return this.handleUpdateUserErrors(result.data.metaobjectDefinitionUpdate.userErrors, definition, targetDefinition);
      }
      
      // Handle successful update
      if (verbose) {
        console.log(chalk.green(`        ✓ Updated successfully`));
      }
      return { success: true, created: false, updated: true };
      
    } catch (error) {
      // Handle access denied errors at GraphQL level
      if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
        return { success: true, created: false, updated: false, skipped: true, skipReason: 'access_denied' };
      }
      throw error; // Re-throw for global error handler
    }
  }

  // Create a single metaobject definition
  async createSingleMetaobjectDefinition(definition, gidMapping, verbose = false) {
    this.logDefinitionDebugInfo(definition, verbose);
    
    try {
      const input = this.buildDefinitionInput(definition, gidMapping, verbose);
      
      let result;
      try {
        result = await this.targetClient.request(CREATE_METAOBJECT_DEFINITION, {
          variables: { definition: input }
        });
      } catch (error) {
        // Handle reserved type errors
        if (error.message?.includes('Not authorized') && error.message.includes('reserved')) {
          return { success: true, created: false, updated: true };
        }
        
        // Add context to other errors
        const enhancedMessage = `Failed to create metaobject definition:\n` +
          `  Name: ${definition.name}\n` +
          `  Type: ${definition.type}\n` +
          `  ID: ${definition.id || 'N/A'}\n` +
          `\n${error.message}`;
        error.message = enhancedMessage;
        throw error;
      }
      
      // Handle user errors
      if (result.data.metaobjectDefinitionCreate.userErrors.length > 0) {
        return this.handleDefinitionUserErrors(result.data.metaobjectDefinitionCreate.userErrors, definition);
      }
      
      // Handle successful creation
      return this.handleSuccessfulCreation(result, definition, gidMapping, verbose);
      
    } catch (error) {
      // Handle access denied errors at GraphQL level
      if (error.message.includes('Access denied') || error.message.includes('ACCESS_DENIED')) {
        return { success: true, created: false, skipped: true, skipReason: 'access_denied' };
      }
      throw error; // Re-throw for global error handler
    }
  }
  
  // Build existing definitions set and GID mapping from target store
  async buildExistingDefinitionsAndMapping(definitions, verbose) {
    const existingDefinitions = new Set();
    const targetDefinitionsMap = new Map();
    const gidMapping = new Map();
    
    try {
      const response = await this.targetClient.request(`
        query GetMetaobjectDefinitions($first: Int!) {
          metaobjectDefinitions(first: $first) {
            edges {
              node {
                id
                type
                name
                description
                access {
                  admin
                  storefront
                }
                fieldDefinitions {
                  key
                  name
                  description
                  required
                  type {
                    name
                    category
                  }
                  validations {
                    name
                    value
                  }
                }
              }
            }
          }
        }
      `, {
        variables: { first: 250 }
      });
      
      for (const edge of response.data.metaobjectDefinitions.edges) {
        const def = edge.node;
        existingDefinitions.add(def.type);
        targetDefinitionsMap.set(def.type, def);
        
        // Try to find the corresponding source definition to map GIDs
        const sourceDefinition = definitions.find(sourceDef => sourceDef.type === def.type);
        if (sourceDefinition?.id) {
          gidMapping.set(sourceDefinition.id, def.id);
          if (verbose) {
            console.log(chalk.gray(`      Mapped GID: ${sourceDefinition.id} -> ${def.id} (${def.type})`));
          }
        }
      }
      
      if (verbose && existingDefinitions.size > 0) {
        console.log(chalk.gray(`      Found ${existingDefinitions.size} existing metaobject definitions in target`));
      }
    } catch (error) {
      if (verbose) {
        console.log(chalk.gray(`    Could not query existing metaobject definitions`));
      }
    }
    
    return { existingDefinitions, targetDefinitionsMap, gidMapping };
  }

  // Handle reserved type error
  handleReservedTypeError(definition, notices, appliedDefinitions) {
    notices.push(`Metaobject definition '${definition.type}' is reserved for another application`);
    appliedDefinitions.add(definition.type);
    return { totalSkipped: 1, totalCreated: 0, totalUpdated: 0, totalErrors: 0 };
  }

  // Handle successful result
  handleSuccessfulResult(result, definition, appliedDefinitions, notices) {
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalSkipped = 0;
    
    if (result.created) {
      totalCreated = 1;
    } else if (result.updated) {
      totalUpdated = 1;
    } else if (result.skipped) {
      totalSkipped = 1;
      if (result.skipReason === 'reserved_type') {
        notices.push(`Metaobject definition '${definition.type}' is reserved for another application`);
      } else if (result.skipReason === 'no_changes') {
        // No message needed for no changes
      }
    }
    appliedDefinitions.add(definition.type);
    
    return { totalCreated, totalUpdated, totalSkipped, totalErrors: 0 };
  }

  // Handle definition processing error
  handleDefinitionError(error, definition, failedDefinitions) {
    failedDefinitions.push({
      name: definition.name,
      type: definition.type,
      error: error.message || error
    });
    console.error(chalk.red(`    Error: ${definition.type} - ${error.message || error}`));
    return { totalCreated: 0, totalUpdated: 0, totalSkipped: 0, totalErrors: 1 };
  }

  // Process a single definition
  async processSingleDefinition(definition, definitions, appliedDefinitions, existingDefinitions, targetDefinitionsMap, gidMapping, verbose, notices, failedDefinitions) {
    if (appliedDefinitions.has(definition.type)) {
      return { totalCreated: 0, totalUpdated: 0, totalSkipped: 0, totalErrors: 0 }; // Already applied as a dependency
    }
    
    try {
      const result = await this.applyMetaobjectDefinitionWithDependencies(
        definition, definitions, appliedDefinitions, existingDefinitions, targetDefinitionsMap, gidMapping, verbose
      );
      
      if (result.success) {
        return this.handleSuccessfulResult(result, definition, appliedDefinitions, notices);
      } else {
        return this.handleDefinitionError(result.error || 'Unknown error', definition, failedDefinitions);
      }
    } catch (error) {
      // Check if it's a reserved type error (non-critical, just skip)
      if (error.message?.includes('Not authorized') && error.message.includes('reserved')) {
        return this.handleReservedTypeError(definition, notices, appliedDefinitions);
      }
      
      return this.handleDefinitionError(error, definition, failedDefinitions);
    }
  }

  // Log failed definitions summary
  logFailedDefinitions(failedDefinitions, verbose) {
    if (failedDefinitions.length > 0 && verbose) {
      console.log(chalk.red('\n    Failed definitions:'));
      failedDefinitions.forEach(failed => {
        console.log(chalk.red(`      - ${failed.name} (${failed.type}): ${failed.error}`));
      });
    }
  }

  async applyMetaobjectDefinitions(verbose = false) {
    return this.standardApply(async () => {
      const definitions = this.db.getSourceMetaobjectDefinitions();
      let totalCreated = 0;
      let totalUpdated = 0;
      let totalSkipped = 0;
      let totalErrors = 0;
      const notices = [];
      const failedDefinitions = [];
    
      // Build existing definitions and GID mapping
      const { existingDefinitions, targetDefinitionsMap, gidMapping } = await this.buildExistingDefinitionsAndMapping(definitions, verbose);
      
      // Track applied definitions to avoid duplicates
      const appliedDefinitions = new Set();
      
      const totalCount = definitions.length;
      let processedCount = 0;
      
      // Apply each definition with recursive dependency resolution
      for (const definition of definitions) {
        processedCount++;
        
        // Update progress indicator for non-verbose mode
        if (!verbose && totalCount > 0) {
          this.updateProgress(processedCount, totalCount, verbose);
        }
        
        const result = await this.processSingleDefinition(
          definition, definitions, appliedDefinitions, existingDefinitions, 
          targetDefinitionsMap, gidMapping, verbose, notices, failedDefinitions
        );
        
        totalCreated += result.totalCreated || 0;
        totalUpdated += result.totalUpdated || 0;
        totalSkipped += result.totalSkipped || 0;
        totalErrors += result.totalErrors || 0;
      }
      
      this.logFailedDefinitions(failedDefinitions, verbose);
      
      // Clear progress indicator before showing results
      if (!verbose && totalCount > 0) {
        this.clearProgress(verbose);
      }
      
      return {
        created: totalCreated,
        updated: totalUpdated,
        skipped: totalSkipped,
        errors: totalErrors,
        notices: notices
      };
    }, { verbose });
  }
}