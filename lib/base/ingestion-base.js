import { OutputFormatter, ProgressTracker } from '../utils/output.js';
import { formatSyncMessage } from '../utils/date-formatter.js';
import { withThrottleHandling } from '../utils/throttle-handler.js';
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
    // Ensure variables.first is a proper integer
    if (variables.first !== undefined) {
      if (typeof variables.first !== 'number' || isNaN(variables.first)) {
        variables.first = 50; // Default fallback
      }
    }
    
    const response = await withThrottleHandling(
      () => this.sourceClient.request(query, { variables }),
      { 
        verbose: false, 
        maxRetries: 5, 
        initialDelay: 1000 
      }
    );
    const pathParts = dataPath.split('.');
    let data = response;
    for (const part of pathParts) {
      data = data?.[part];
    }
    return data;
  }
  
  async processPageResults(edges, processFunc, counts) {
    for (const edge of edges) {
      try {
        const result = await processFunc(edge.node);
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
    const defaultPageSize = variables.first || 50; // Use provided page size or default to 50
    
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

  // Enhanced time-based pagination for resources with updatedAt timestamps
  async timeBasedPagination(query, processFunc, options = {}) {
    const { 
      verbose = false, 
      limit = null, 
      fresh = false,
      pageSize: defaultPageSize = 100,
      maxEmptyPages = 3,
      timestampField = 'updatedAt',
      queryFilter = ''
    } = options;

    // Initialize progress tracker
    const progressTracker = this.createProgressTracker();
    progressTracker.showInitial(verbose);

    // Get sync timestamp
    const cursorData = this.getCursorData();
    let syncedThrough = cursorData?.synced_through || '1970-01-01T00:00:00Z';
    if (fresh) {
      syncedThrough = '1970-01-01T00:00:00Z';
      this.clearCursor();
    }

    const counts = { created: 0, updated: 0, total: 0, errors: 0 };
    let hasMore = true;
    let emptyPages = 0;
    let endCursor = null;
    let latestTimestamp = syncedThrough;

    while (hasMore && (!limit || counts.total < limit)) {
      let timeQuery = `${timestampField}:>'${syncedThrough}'`;
      if (queryFilter) {
        timeQuery = `${timeQuery} AND ${queryFilter}`;
      }
      const pageSize = limit ? Math.min(defaultPageSize, limit - counts.total) : defaultPageSize;
      
      progressTracker.update(counts.total, null, verbose);
      
      try {
        const response = await withThrottleHandling(
          () => this.sourceClient.request(query, {
            variables: { first: pageSize, after: endCursor, query: timeQuery }
          }),
          { 
            verbose, 
            maxRetries: 5, 
            initialDelay: 1000 
          }
        );
        
        // Navigate to data path based on resource type
        const dataPath = Object.keys(response.data)[0];
        const { edges, pageInfo } = response.data[dataPath];
        
        // Handle empty pages
        if (edges.length === 0) {
          emptyPages++;
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            break;
          }
          endCursor = pageInfo.endCursor;
          continue;
        }
        
        emptyPages = 0;
        
        // Process each item
        for (const edge of edges) {
          await processFunc(edge.node, counts, verbose);
          counts.total++;
          
          // Track latest timestamp
          const nodeTimestamp = edge.node[timestampField];
          if (nodeTimestamp && nodeTimestamp > latestTimestamp) {
            latestTimestamp = nodeTimestamp;
          }
        }
        
        // Update sync position
        const lastNode = edges[edges.length - 1].node;
        syncedThrough = lastNode[timestampField];
        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;
        
        // Save NULL for endCursor so next sync starts fresh with time-based query
        this.saveCursor(null, syncedThrough);
        
      } catch (error) {
        progressTracker.clear(verbose);
        OutputFormatter.error(`Error ingesting ${this.resourceType}: ${error.message}`);
        throw error;
      }
    }
    
    // Complete progress tracking
    progressTracker.complete(counts, {
      fresh,
      latestTimestamp: syncedThrough === '1970-01-01T00:00:00Z' ? null : syncedThrough,
      formatSyncMessage,
      verbose
    });
    
    return counts.total;
  }

  // Progress tracking methods - delegate to ProgressTracker
  createProgressTracker() {
    return new ProgressTracker(this.resourceType, 'Ingesting');
  }

  showInitialProgress(verbose = false) {
    // Deprecated - use ProgressTracker directly
    const tracker = this.createProgressTracker();
    tracker.showInitial(verbose);
  }

  updateProgress(total, verbose = false) {
    // Deprecated - use ProgressTracker directly
    const tracker = this.createProgressTracker();
    tracker.update(total, null, verbose);
  }

  clearProgress(verbose = false) {
    // Deprecated - use ProgressTracker directly
    if (!verbose) {
      OutputFormatter.clearLine();
    }
  }

  showCompletionMessage(counts, fresh = false) {
    // Deprecated - use ProgressTracker directly
    const { latestTimestamp } = counts;
    let timestampToShow = latestTimestamp;
    if (!timestampToShow && counts.total === 0 && !fresh) {
      const cursor = this.getCursorData();
      timestampToShow = cursor?.synced_through;
    }
    
    const tracker = this.createProgressTracker();
    tracker.complete(counts, {
      fresh,
      latestTimestamp: timestampToShow,
      formatSyncMessage
    });
  }
  
  getCursorData() {
    return this.db.getCursor(this.resourceType);
  }
}