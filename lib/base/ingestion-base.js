import { OutputFormatter } from '../utils/output.js';
import { formatSyncMessage } from '../utils/date-formatter.js';
import chalk from 'chalk';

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
  
  saveCursor(cursor, syncedThrough = null) {
    // Use the provided syncedThrough timestamp, or current time as fallback
    const timestamp = syncedThrough || new Date().toISOString();
    this.db.setCursor(this.resourceType, timestamp, cursor);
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
    let latestTimestamp = null;
    const defaultPageSize = variables.first || 250; // Use provided page size or default to 250
    
    while (hasNextPage && (!limit || totalFetched < limit)) {
      const pageSize = limit ? Math.min(defaultPageSize, limit - totalFetched) : defaultPageSize;
      variables.first = pageSize;
      
      
      const data = await this.fetchPage(query, variables, dataPath);
      const edges = data.edges || [];
      
      // Track the latest timestamp from the records
      for (const edge of edges) {
        const node = edge.node;
        // Check for updatedAt or createdAt timestamp
        const timestamp = node.updatedAt || node.createdAt;
        if (timestamp && (!latestTimestamp || timestamp > latestTimestamp)) {
          latestTimestamp = timestamp;
        }
      }
      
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
        this.saveCursor(variables.after, latestTimestamp);
      }
      
      if (!verbose) {
        OutputFormatter.progress(totalFetched, totalFetched, `Fetched ${this.resourceType}`);
      }
    }
    
    // Save final cursor even when done
    if (variables.after) {
      this.saveCursor(variables.after, latestTimestamp);
    }
    
    if (!verbose) {
      OutputFormatter.clearLine();
    }
    
    return { ...counts, total: totalFetched, latestTimestamp };
  }

  showInitialProgress(verbose = false) {
    if (!verbose) {
      process.stdout.write(chalk.cyan(`  Ingesting ${this.resourceType}...`) + ` 0 total`);
    }
  }

  updateProgress(total, verbose = false) {
    if (!verbose) {
      process.stdout.write(chalk.cyan(`\r  Ingesting ${this.resourceType}...`) + ` ${total} total`);
    }
  }

  clearProgress(verbose = false) {
    if (!verbose) {
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
    }
  }

  showCompletionMessage(counts, fresh = false) {
    const { total = 0, created = 0, updated = 0, errors = 0, latestTimestamp } = counts;
    const message = `✓ Ingested ${total} ${this.resourceType} (${created} created, ${updated} updated)`;
    // Use the latestTimestamp from the actual records, or fall back to cursor if no new records
    let timestampToShow = latestTimestamp;
    if (!timestampToShow && total === 0 && !fresh) {
      // If nothing was fetched, use the cursor's timestamp to show when we last synced
      const cursor = this.getCursorData();
      timestampToShow = cursor?.synced_through;
    }
    const finalMessage = formatSyncMessage(message, timestampToShow, fresh);
    OutputFormatter.success(finalMessage, '  ');
    if (errors > 0) {
      OutputFormatter.error(`Errors: ${errors}`, '    ');
    }
  }
  
  getCursorData() {
    return this.db.getCursor(this.resourceType);
  }
}