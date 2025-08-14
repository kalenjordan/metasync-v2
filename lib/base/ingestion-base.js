import { OutputFormatter } from '../utils/output.js';

export class IngestionBase {
  constructor(sourceClient, database, resourceType, options = {}) {
    this.sourceClient = sourceClient;
    this.db = database;
    this.resourceType = resourceType;
    this.slowMode = options.slow || false;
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
  
  async delay(ms = 1000) {
    if (this.slowMode) {
      await new Promise(resolve => setTimeout(resolve, ms));
    }
  }
  
  async fetchPage(query, variables, dataPath) {
    const response = await this.sourceClient.request(query, { variables });
    const pathParts = dataPath.split('.');
    let data = response;
    for (const part of pathParts) {
      data = data[part];
    }
    return data;
  }
  
  async processPageResults(edges, processFunc, counts) {
    for (const edge of edges) {
      try {
        const result = processFunc(edge.node);
        if (result.created) counts.created++;
        if (result.updated) counts.updated++;
        if (result.skipped) counts.skipped = (counts.skipped || 0) + 1;
        // Add delay in slow mode for each item
        await this.delay(100);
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
    const defaultPageSize = variables.first || 250; // Use provided page size or default to 250
    
    while (hasNextPage && (!limit || totalFetched < limit)) {
      const pageSize = limit ? Math.min(defaultPageSize, limit - totalFetched) : defaultPageSize;
      variables.first = pageSize;
      
      if (verbose) {
        OutputFormatter.gray(`  Fetching ${this.resourceType} page...`);
      }
      
      const data = await this.fetchPage(query, variables, dataPath);
      const edges = data.edges || [];
      
      await this.processPageResults(edges, processFunc, counts);
      
      totalFetched += edges.length;
      hasNextPage = data.pageInfo?.hasNextPage;
      
      // Only set after if we have a cursor
      if (data.pageInfo?.endCursor) {
        variables.after = data.pageInfo.endCursor;
      } else if ('after' in variables) {
        delete variables.after;
      }
      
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

  showInitialProgress(verbose = false) {
    if (!verbose) {
      process.stdout.write(`  Ingesting ${this.resourceType}... 0 total`);
    }
  }

  updateProgress(total, verbose = false) {
    if (!verbose) {
      process.stdout.write(`\r  Ingesting ${this.resourceType}... ${total} total`);
    }
  }

  clearProgress(verbose = false) {
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
  }

  showCompletionMessage(counts) {
    const { total = 0, created = 0, updated = 0, errors = 0 } = counts;
    OutputFormatter.success(`✓ Ingested ${total} ${this.resourceType} (${created} created, ${updated} updated)`, '  ');
    if (errors > 0) {
      OutputFormatter.error(`Errors: ${errors}`, '    ');
    }
  }
}