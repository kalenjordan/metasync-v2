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

const CREATE_METAOBJECT = `
  mutation CreateMetaobject($metaobject: MetaobjectCreateInput!) {
    metaobjectCreate(metaobject: $metaobject) {
      metaobject {
        id
        handle
        type
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_METAOBJECT = `
  mutation UpdateMetaobject($id: ID!, $metaobject: MetaobjectUpdateInput!) {
    metaobjectUpdate(id: $id, metaobject: $metaobject) {
      metaobject {
        id
        handle
        type
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const GET_METAOBJECTS = `
  query GetMetaobjects($type: String!, $first: Int!, $after: String) {
    metaobjects(type: $type, first: $first, after: $after) {
      edges {
        node {
          id
          handle
          type
          fields {
            key
            value
            type
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export class MetaobjectsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'metaobjects');
    this.skipAutoMapping = options.skipAutoMapping || false;
  }
  
  // Map a single reference GID to its target equivalent
  mapSingleReference(resourceType, sourceGid) {
    const mapping = this.db.getIdMap(resourceType, sourceGid);
    return mapping?.target_gid || null;
  }

  // Handle file reference mapping with error on missing reference
  handleFileReference(field, value) {
    if (!value?.includes('gid://shopify/')) {
      return value;
    }

    const mappedGid = this.mapSingleReference('file', value);
    if (mappedGid) {
      return mappedGid;
    }

    throw new SyncError(
      `File reference not found in target store`,
      {
        field: field.key,
        fieldType: field.type,
        sourceGid: value,
        message: `File '${value}' must be synced before metaobjects. Run 'metasync sync files' first.`
      }
    );
  }

  // Handle single reference mapping with null on missing reference
  handleSingleReference(resourceType, value, isRequired = true) {
    const resourcePrefix = this.getResourcePrefix(resourceType);
    if (!value?.includes(`gid://shopify/${resourcePrefix}/`)) {
      return value;
    }

    const mappedGid = this.mapSingleReference(resourceType, value);
    if (mappedGid) {
      return mappedGid;
    }

    if (isRequired) {
      return null; // Signal that this field should skip the entire metaobject
    }

    // For optional references like products, log warning and clear value
    console.log(chalk.yellow(`      Warning: ${resourceType} reference ${value} not found in target`));
    return '';
  }

  // Get the correct resource prefix for Shopify GIDs
  getResourcePrefix(resourceType) {
    switch (resourceType) {
      case 'metaobject': return 'Metaobject';
      case 'product': return 'Product';
      case 'collection': return 'Collection';
      case 'file': return 'MediaImage';
      default: return resourceType;
    }
  }

  // Handle list of references
  handleReferenceList(resourceType, value, isRequired = true) {
    if (!value) return value;

    try {
      const refs = JSON.parse(value);
      if (!Array.isArray(refs)) return value;

      const mappedRefs = [];
      const resourcePrefix = this.getResourcePrefix(resourceType);
      for (const ref of refs) {
        if (ref?.includes(`gid://shopify/${resourcePrefix}/`)) {
          const mappedGid = this.mapSingleReference(resourceType, ref);
          if (mappedGid) {
            mappedRefs.push(mappedGid);
          } else if (isRequired) {
            return null; // Signal that this field should skip the entire metaobject
          } else {
            console.log(chalk.yellow(`      Warning: ${resourceType} reference ${ref} not found in target - skipping`));
          }
        } else if (ref) {
          mappedRefs.push(ref);
        }
      }
      return JSON.stringify(mappedRefs);
    } catch (e) {
      return value; // Not valid JSON, keep original
    }
  }

  // Get default value for null/undefined fields based on type
  getDefaultValue(fieldType) {
    if (fieldType === 'boolean') {
      return 'false'; // Booleans are strings in metaobject API
    }
    if (fieldType?.startsWith('list.')) {
      return '[]'; // Empty array for list types
    }
    if (fieldType === 'number_integer' || fieldType === 'number_decimal') {
      return '0'; // Default to 0 for numbers
    }
    return ''; // Empty string for other types
  }

  // Main field sanitization method
  sanitizeFieldValue(field) {
    let value = field.value;
    
    // Handle different field types
    switch (field.type) {
      case 'file_reference':
        value = this.handleFileReference(field, value);
        break;
        
      case 'metaobject_reference':
        value = this.handleSingleReference('metaobject', value, true);
        if (value === null) return null;
        break;
        
      case 'list.metaobject_reference':
        value = this.handleReferenceList('metaobject', value, true);
        if (value === null) return null;
        break;
        
      case 'product_reference':
        value = this.handleSingleReference('product', value, false);
        break;
        
      case 'list.product_reference':
        value = this.handleReferenceList('product', value, false);
        break;
    }
    
    // Handle null/undefined values
    if (value === null || value === undefined) {
      value = this.getDefaultValue(field.type);
    }
    
    return {
      key: field.key,
      value: value
    };
  }

  // Fetch existing metaobjects of a specific type from target store
  async fetchExistingMetaobjects(type, verbose) {
    const existingMap = new Map();
    try {
      let hasNextPage = true;
      let cursor = null;
      
      while (hasNextPage) {
        const response = await this.targetClient.request(GET_METAOBJECTS, {
          variables: {
            type,
            first: 250,
            after: cursor
          }
        });
        
        for (const edge of response.data.metaobjects.edges) {
          const obj = edge.node;
          if (obj.handle) {
            existingMap.set(obj.handle, obj);
          }
        }
        
        hasNextPage = response.data.metaobjects.pageInfo.hasNextPage;
        cursor = response.data.metaobjects.pageInfo.endCursor;
      }
    } catch (error) {
      if (verbose) {
        console.log(chalk.gray(`      Could not fetch existing ${type} metaobjects: ${error.message}`));
      }
    }
    return existingMap;
  }

  // Sanitize all fields for a metaobject, returning null if invalid references found
  sanitizeMetaobjectFields(metaobject, verbose) {
    const sanitizedFields = [];
    
    for (const field of metaobject.fields) {
      const sanitized = this.sanitizeFieldValue(field);
      if (sanitized === null) {
        if (verbose) {
          console.log(chalk.yellow(`      Skipped: ${metaobject.handle || metaobject.type} (missing references)`));
        }
        return null; // Signal that metaobject should be skipped
      }
      sanitizedFields.push(sanitized);
    }
    
    return sanitizedFields;
  }

  // Update an existing metaobject
  async updateMetaobject(metaobject, existing, sanitizedFields, verbose) {
    const input = { fields: sanitizedFields };
    
    const result = await this.targetClient.request(UPDATE_METAOBJECT, {
      variables: {
        id: existing.id,
        metaobject: input
      }
    });
    
    if (result.data.metaobjectUpdate.userErrors.length > 0) {
      if (verbose) {
        console.log(chalk.red(`      Failed to update ${metaobject.handle}: ${result.data.metaobjectUpdate.userErrors[0].message}`));
      }
      return { created: 0, updated: 0, errors: 1 };
    }
    
    if (verbose) {
      console.log(chalk.gray(`      Updated: ${metaobject.handle}`));
    }
    return { created: 0, updated: 1, errors: 0 };
  }

  // Create a new metaobject
  async createMetaobject(metaobject, type, sanitizedFields, verbose) {
    const input = {
      type,
      handle: metaobject.handle,
      fields: sanitizedFields
    };
    
    const result = await this.targetClient.request(CREATE_METAOBJECT, {
      variables: { metaobject: input }
    });
    
    if (result.data.metaobjectCreate.userErrors.length > 0) {
      const error = result.data.metaobjectCreate.userErrors[0];
      
      // Check if it's a duplicate or reserved error
      if (error.message.includes('already exists') || error.message.includes('reserved')) {
        if (verbose) {
          console.log(chalk.gray(`      Skipped: ${metaobject.handle || type}`));
        }
        return { created: 0, updated: 1, errors: 0 };
      }
      
      if (verbose) {
        console.log(chalk.red(`      Failed to create ${metaobject.handle || type}: ${error.message}`));
      }
      return { created: 0, updated: 0, errors: 1 };
    }
    
    if (verbose) {
      console.log(chalk.green(`      Created: ${metaobject.handle || result.data.metaobjectCreate.metaobject.id}`));
    }
    return { created: 1, updated: 0, errors: 0 };
  }

  // Process a single metaobject (create or update)
  async processMetaobject(metaobject, existing, type, verbose) {
    const sanitizedFields = this.sanitizeMetaobjectFields(metaobject, verbose);
    if (sanitizedFields === null) {
      return { created: 0, updated: 1, errors: 0 }; // Count as updated for skipped items
    }
    
    if (existing) {
      return await this.updateMetaobject(metaobject, existing, sanitizedFields, verbose);
    } else {
      return await this.createMetaobject(metaobject, type, sanitizedFields, verbose);
    }
  }
  
  async apply(verbose = false) {
    return this.standardApply(async () => {
      const metaobjects = this.db.getSourceMetaobjects();
      
      if (!metaobjects || metaobjects.length === 0) {
        if (verbose) {
          console.log(chalk.gray('    No metaobjects to apply'));
        }
        return {
          created: 0,
          updated: 0,
          errors: 0
        };
      }
      
      let created = 0;
      let updated = 0;
      let errors = 0;
    
    const metaobjectsByType = this.groupMetaobjectsByType(metaobjects);
    
    for (const [type, typeMetaobjects] of Object.entries(metaobjectsByType)) {
      const results = await this.processMetaobjectsOfType(type, typeMetaobjects, verbose);
      created += results.created;
      updated += results.updated;
      errors += results.errors;
    }
    
    return {
      created,
      updated,
      errors
    };
    }, { verbose });
  }

  // Group metaobjects by type for efficient processing
  groupMetaobjectsByType(metaobjects) {
    const metaobjectsByType = {};
    for (const metaobject of metaobjects) {
      if (!metaobjectsByType[metaobject.type]) {
        metaobjectsByType[metaobject.type] = [];
      }
      metaobjectsByType[metaobject.type].push(metaobject);
    }
    return metaobjectsByType;
  }

  // Handle metaobject processing errors
  handleMetaobjectError(error, type, metaobject) {
    const enhancedError = new SyncError(
      `Failed to create/update metaobject: ${error.message}`,
      {
        type: type,
        handle: metaobject.handle,
        fields: metaobject.fields,
        originalError: error.message
      }
    );
    handleError(enhancedError, 'CREATE_METAOBJECT', metaobject, false);
  }

  // Process all metaobjects of a specific type
  async processMetaobjectsOfType(type, typeMetaobjects, verbose) {
    if (verbose) {
      console.log(chalk.gray(`    Processing ${typeMetaobjects.length} ${type} metaobjects...`));
    }
    
    const existingMap = await this.fetchExistingMetaobjects(type, verbose);
    let created = 0;
    let updated = 0;
    let errors = 0;
    
    for (const metaobject of typeMetaobjects) {
      try {
        const existing = metaobject.handle ? existingMap.get(metaobject.handle) : null;
        const result = await this.processMetaobject(metaobject, existing, type, verbose);
        created += result.created;
        updated += result.updated;
        errors += result.errors;
      } catch (error) {
        errors++;
        this.handleMetaobjectError(error, type, metaobject);
      }
    }
    
    return { created, updated, errors };
  }
}

export class MetaobjectDefinitionsApply extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'metaobject definitions');
  }
  
  // Check if definition is already processed or exists
  checkDefinitionStatus(definition, appliedDefinitions, existingDefinitions) {
    if (appliedDefinitions.has(definition.type)) {
      return { shouldSkip: true, result: { success: true, created: false, updated: true } };
    }
    
    if (existingDefinitions.has(definition.type)) {
      appliedDefinitions.add(definition.type);
      return { shouldSkip: true, result: { success: true, created: false, updated: true } };
    }
    
    return { shouldSkip: false };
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
  async resolveDependencies(dependencies, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose) {
    for (const dependencyDef of dependencies) {
      if (!appliedDefinitions.has(dependencyDef.type)) {
        if (verbose) {
          console.log(chalk.yellow(`      → Dependency needed: ${dependencyDef.name} (${dependencyDef.type})`));
        }
        
        const depResult = await this.applyMetaobjectDefinitionWithDependencies(
          dependencyDef, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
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
  async applyMetaobjectDefinitionWithDependencies(definition, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose = false) {
    // Check if already processed
    const status = this.checkDefinitionStatus(definition, appliedDefinitions, existingDefinitions);
    if (status.shouldSkip) {
      return status.result;
    }
    
    // Log processing info
    if (verbose) {
      console.log(chalk.cyan(`    Processing: ${definition.name} (${definition.type})`));
      console.log(chalk.gray(`      GID: ${definition.id || 'no GID'}`));
    }
    
    // Find and resolve dependencies first
    const dependencies = this.findDependencies(definition, allDefinitions);
    const dependencyResult = await this.resolveDependencies(
      dependencies, allDefinitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
    );
    
    if (!dependencyResult.success) {
      return { success: false, created: false, updated: false, error: dependencyResult.error };
    }
    
    // Now apply this definition
    return await this.createSingleMetaobjectDefinition(definition, gidMapping, verbose);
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
    
    return { existingDefinitions, gidMapping };
  }

  // Handle reserved type error
  handleReservedTypeError(definition, notices, appliedDefinitions) {
    notices.push(`Metaobject definition '${definition.type}' is reserved for another application`);
    appliedDefinitions.add(definition.type);
    return { totalSkipped: 1, totalCreated: 0, totalErrors: 0 };
  }

  // Handle successful result
  handleSuccessfulResult(result, definition, appliedDefinitions, notices) {
    let totalCreated = 0;
    let totalSkipped = 0;
    
    if (result.created) {
      totalCreated = 1;
    } else if (result.skipped) {
      totalSkipped = 1;
      if (result.skipReason === 'reserved_type') {
        notices.push(`Metaobject definition '${definition.type}' is reserved for another application`);
      }
    }
    appliedDefinitions.add(definition.type);
    
    return { totalCreated, totalSkipped, totalErrors: 0 };
  }

  // Handle definition processing error
  handleDefinitionError(error, definition, failedDefinitions) {
    failedDefinitions.push({
      name: definition.name,
      type: definition.type,
      error: error.message || error
    });
    console.error(chalk.red(`    Error: ${definition.type} - ${error.message || error}`));
    return { totalCreated: 0, totalSkipped: 0, totalErrors: 1 };
  }

  // Process a single definition
  async processSingleDefinition(definition, definitions, appliedDefinitions, existingDefinitions, gidMapping, verbose, notices, failedDefinitions) {
    if (appliedDefinitions.has(definition.type)) {
      return { totalCreated: 0, totalSkipped: 0, totalErrors: 0 }; // Already applied as a dependency
    }
    
    try {
      const result = await this.applyMetaobjectDefinitionWithDependencies(
        definition, definitions, appliedDefinitions, existingDefinitions, gidMapping, verbose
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
      let totalSkipped = 0;
      let totalErrors = 0;
      const notices = [];
      const failedDefinitions = [];
    
      // Build existing definitions and GID mapping
      const { existingDefinitions, gidMapping } = await this.buildExistingDefinitionsAndMapping(definitions, verbose);
      
      // Track applied definitions to avoid duplicates
      const appliedDefinitions = new Set();
      
      // Apply each definition with recursive dependency resolution
      for (const definition of definitions) {
        const result = await this.processSingleDefinition(
          definition, definitions, appliedDefinitions, existingDefinitions, 
          gidMapping, verbose, notices, failedDefinitions
        );
        
        totalCreated += result.totalCreated;
        totalSkipped += result.totalSkipped;
        totalErrors += result.totalErrors;
      }
      
      this.logFailedDefinitions(failedDefinitions, verbose);
      
      return {
        created: totalCreated,
        updated: 0,
        skipped: totalSkipped,
        errors: totalErrors,
        notices: notices
      };
    }, { verbose });
  }
}