import { OutputFormatter } from '../utils/output.js';

export class IngestionBase {
  constructor(sourceClient, database, resourceType) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.resourceType = resourceType;
  }
  
  getCursor() {
    const cursorData = this.db.getCursor(this.resourceType);
    if (cursorData && cursorData.last_end_cursor) {
      return cursorData.last_end_cursor;
    }
    return null;
  }
  
  saveCursor(cursor) {
    this.db.setCursor(this.resourceType, new Date().toISOString(), cursor);
  }
  
  clearCursor() {
    this.db.clearCursor(this.resourceType);
  }
  
  async fetchPage(query, variables, dataPath) {
    const response = await this.sourceClient.request(query, variables);
    const pathParts = dataPath.split('.');
    let data = response;
    for (const part of pathParts) {
      data = data[part];
    }
    return data;
  }
  
  processPageResults(edges, processFunc, counts) {
    for (const edge of edges) {
      try {
        const result = processFunc(edge.node);
        if (result.created) counts.created++;
        if (result.updated) counts.updated++;
      } catch (error) {
        counts.errors = (counts.errors || 0) + 1;
        OutputFormatter.error(`  Error processing ${this.resourceType}: ${error.message}`);
      }
    }
  }
  
  async paginatedFetch(query, variables, dataPath, processFunc, options = {}) {
    const { verbose = false, limit = null } = options;
    const counts = { created: 0, updated: 0, errors: 0 };
    let hasNextPage = true;
    let totalFetched = 0;
    
    while (hasNextPage && (!limit || totalFetched < limit)) {
      const pageSize = limit ? Math.min(10, limit - totalFetched) : 10;
      variables.first = pageSize;
      
      if (verbose) {
        OutputFormatter.gray(`  Fetching ${this.resourceType} page...`);
      }
      
      const data = await this.fetchPage(query, variables, dataPath);
      const edges = data.edges || [];
      
      this.processPageResults(edges, processFunc, counts);
      
      totalFetched += edges.length;
      hasNextPage = data.pageInfo?.hasNextPage;
      variables.after = data.pageInfo?.endCursor;
      
      if (hasNextPage && variables.after) {
        this.saveCursor(variables.after);
      }
      
      if (!verbose) {
        OutputFormatter.progress(totalFetched, totalFetched, `Fetched ${this.resourceType}`);
      }
    }
    
    if (!verbose) {
      OutputFormatter.clearLine();
    }
    
    return { ...counts, total: totalFetched };
  }
}