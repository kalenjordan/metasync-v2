# Adaptive Page Size for Product Ingestion - Implementation Plan

## Current State

### What We Have
1. **AdaptiveBatchManager** (`lib/utils/adaptive-batch-manager.js`)
   - Sophisticated dynamic batch size adjustment based on API feedback
   - Monitors throttle status and query costs from Shopify responses
   - Automatically scales up/down based on API capacity
   - Used successfully in `MetaobjectsApply` for batch mutations

2. **Throttle Handler** (`lib/utils/throttle-handler.js`)
   - Recently integrated into ingestion-base.js and apply-base.js
   - Provides exponential backoff retry logic for THROTTLED errors
   - Wraps API requests with `withThrottleHandling()`

### Current Problem
- Product ingestion uses **fixed page size of 100** (hardcoded in `products.js` line 107)
- Does not adapt to API capacity or throttle feedback
- Relies only on retry logic after throttling occurs (reactive, not proactive)

## Proposed Solution

### 1. Integrate AdaptiveBatchManager into timeBasedPagination

**File**: `lib/base/ingestion-base.js`

**Changes needed**:
```javascript
// Add import
import { AdaptiveBatchManager } from '../utils/adaptive-batch-manager.js';

// In timeBasedPagination method:
async timeBasedPagination(query, processFunc, options = {}) {
  const { 
    verbose = false, 
    limit = null, 
    fresh = false,
    pageSize: defaultPageSize = 100,  // Keep as initial default
    maxEmptyPages = 3,
    timestampField = 'updatedAt'
  } = options;

  // Create adaptive batch manager
  const batchManager = new AdaptiveBatchManager({
    initialBatchSize: defaultPageSize,
    minBatchSize: 10,      // Safe minimum for products
    maxBatchSize: 250,     // Shopify's max for products query
    verbose
  });

  // ... existing code ...

  while (hasMore && (!limit || counts.total < limit)) {
    // Use adaptive page size instead of fixed
    const pageSize = Math.min(
      batchManager.getBatchSize(),
      limit ? limit - counts.total : batchManager.getBatchSize()
    );
    
    // ... existing query setup ...

    try {
      const response = await withThrottleHandling(
        () => this.sourceClient.request(query, {
          variables: { first: pageSize, after: endCursor, query: queryFilter }
        }),
        { verbose, maxRetries: 5, initialDelay: 1000 }
      );
      
      // Adapt batch size based on response
      const adaptResult = await batchManager.adapt(response);
      
      // If we're being throttled too much, consider stopping
      if (!adaptResult.shouldContinue) {
        console.log(chalk.yellow('  ⚠ Too many consecutive throttles, stopping ingestion'));
        break;
      }
      
      // ... rest of existing processing ...
    }
  }
}
```

### 2. Extract Throttle Metrics from Responses

The AdaptiveBatchManager already knows how to extract metrics from:
- `response.extensions.cost`
- `response.extensions.cost.throttleStatus`
- GraphQL error responses with THROTTLED codes

### 3. Benefits of This Approach

1. **Proactive Throttle Prevention**
   - Reduces page size when API capacity drops below 30%
   - Prevents hitting throttle limits in the first place

2. **Optimized Throughput**
   - Increases page size when API has >70% capacity available
   - Maximizes ingestion speed when possible

3. **Intelligent Recovery**
   - Combines with existing retry logic for comprehensive handling
   - Reduces batch size after throttles to recover faster

4. **Visibility**
   - In verbose mode, shows when batch size is adjusted and why
   - Helps diagnose performance issues

## Implementation Steps

1. **Add AdaptiveBatchManager import** to `ingestion-base.js`
2. **Create manager instance** in `timeBasedPagination` method
3. **Replace fixed pageSize** with `batchManager.getBatchSize()`
4. **Call `batchManager.adapt(response)`** after each successful request
5. **Handle adaptation results** (wait time, should continue, etc.)
6. **Test with various scenarios**:
   - Normal operation (should scale up)
   - Heavy API load (should scale down)
   - Throttled responses (should reduce and retry)

## Configuration Considerations

### Page Size Limits by Resource Type
- **Products**: 10-250 (complex queries with variants/metafields)
- **Collections**: 10-250 (simpler queries)
- **Metaobjects**: 10-250 (depends on field complexity)
- **Files**: 10-100 (includes binary data)

### Cost Calculations
- Product queries with metafields: ~10-20 points per item
- Max query cost: 1000 points
- Safe batch sizes: 
  - Products: 50-100 typical
  - With many metafields: 30-50

## Testing Plan

1. **Test with demo store** (small dataset)
   ```bash
   ./cli.js sync --source demo --limit 10 --products --verbose
   ```

2. **Test with larger store** under load
   ```bash
   ./cli.js sync --source tapestry-dev --products --verbose
   ```

3. **Monitor for**:
   - Batch size adjustments in logs
   - Throttle handling behavior
   - Overall ingestion speed
   - Error rates

## Future Enhancements

1. **Persistent batch size memory**
   - Save successful batch sizes per shop
   - Start with optimized size on next run

2. **Resource-specific tuning**
   - Different initial/max sizes for different resources
   - Based on query complexity

3. **Time-of-day optimization**
   - Adjust aggressiveness based on typical API load patterns
   - More aggressive during off-peak hours