# Base Classes Architecture

## IngestionBase (lib/base/ingestion-base.js)
**CRITICAL**: All ingestion modules MUST extend this base class. It provides:

### Constructor
```javascript
constructor(sourceClient, database, resourceType)
```

### Key Methods
- `getCursor(verbose)`: Retrieve saved cursor for resumption
- `saveCursor(cursor)`: Save progress for resumable operations
- `clearCursor()`: Clear saved cursor
- `fetchPage(query, variables, dataPath)`: Execute GraphQL query and navigate to data
- `processPageResults(edges, processFunc, counts)`: Process fetched items with error handling
- `paginatedFetch(query, variables, dataPath, processFunc, options)`: Handle paginated API calls with automatic cursor management

### Usage Pattern
```javascript
export class YourIngestion extends IngestionBase {
  constructor(sourceClient, database) {
    super(sourceClient, database, 'your_resource_type');
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    // Implementation using this.paginatedFetch()
  }
}
```

## ApplyBase (lib/base/apply-base.js)
**CRITICAL**: All apply modules MUST extend this base class. It provides:

### Constructor
```javascript
constructor(database, targetClient, resourceType)
```

### Key Methods
- `getCursor(verbose)`: Retrieve saved cursor for resumption
- `saveCursor(cursor)`: Save progress for resumable operations
- `clearCursor()`: Clear saved cursor
- `executeMutation(mutation, variables, options)`: Execute GraphQL mutations with error handling
- `processBatch(items, batchSize, processFunc, options)`: Process items in batches with progress tracking
- `handleUserErrors(userErrors, context)`: Handle GraphQL user errors

### Usage Pattern
```javascript
export class YourApply extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'your_resource_type');
  }
  
  async apply(verbose = false) {
    // Implementation using this.processBatch() or this.executeMutation()
  }
}
```

## Naming Conventions
- Ingestion classes: `{Resource}Ingestion extends IngestionBase`
- Apply classes: `{Resource}Apply extends ApplyBase`