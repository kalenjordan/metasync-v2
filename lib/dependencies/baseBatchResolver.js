export class BaseBatchResolver {
  constructor(sourceClient, targetClient, lookupField) {
    this.sourceClient = sourceClient;
    this.targetClient = targetClient;
    this.lookupField = lookupField;
    this.entityType = 'Entity'; // Override in subclass
  }
  
  async collectDependencies(products) {
    throw new Error('collectDependencies must be implemented by subclass');
  }
  
  async resolveAll(dependencies) {
    if (!dependencies || dependencies.length === 0) {
      return new Map();
    }
    
    const unique = [...new Set(dependencies)];
    
    const existing = await this.fetchExistingBatch(unique);
    const existingMap = new Map();
    
    existing.forEach(entity => {
      const lookupValue = this.getLookupValue(entity);
      existingMap.set(lookupValue, entity);
    });
    
    const missing = unique.filter(dep => !existingMap.has(dep));
    
    if (missing.length > 0) {
      console.log(`Creating ${missing.length} missing ${this.entityType}(s)...`);
      const created = await this.createBatch(missing);
      
      created.forEach(entity => {
        const lookupValue = this.getLookupValue(entity);
        existingMap.set(lookupValue, entity);
      });
    }
    
    return existingMap;
  }
  
  getLookupValue(entity) {
    const fields = this.lookupField.split('.');
    let value = entity;
    for (const field of fields) {
      value = value?.[field];
    }
    return value;
  }
  
  async fetchExistingBatch(lookupValues) {
    throw new Error('fetchExistingBatch must be implemented by subclass');
  }
  
  async createBatch(lookupValues) {
    throw new Error('createBatch must be implemented by subclass');
  }
  
  chunk(array, size) {
    const chunks = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }
}