# Metasync Development Guidelines

## Claude Code Whitelist

The following commands are whitelisted for Claude Code to run without asking permission:
- `Bash(./cli.js *)` - Allow all ./cli.js commands with any arguments

## Architecture Overview

Metasync is a three-phase synchronization system for Shopify stores built on a modular architecture with base classes, database-backed state management, and resumable operations.

### Core Components
- **Base Classes**: `IngestionBase`, `ApplyBase` provide common functionality
- **Database**: SQLite with comprehensive schema for state and mappings
- **GraphQL Utilities**: Consistent query/mutation construction via `GraphQLBuilder`
- **Reference System**: Cross-entity reference extraction and resolution
- **Error Handling**: Structured error types with detailed logging
- **Output Formatting**: Consistent CLI output via `OutputFormatter`

## CLI Structure

### Core Commands
The sync process is controlled by three main commands:
- `sync`: Run the full pipeline (ingestion + apply)
- `ingest`: Pull data from source store to local database (phase 1 only)
- `apply`: Push data from database to target store (phase 2 only)

### Phase Organization
The sync process follows two distinct phases:
1. **Ingestion**: Pull data from source store to local database
2. **Apply**: Push data from database to target store (automatically creates mappings as needed)

### Output Formatting
- Main phase headers have no indentation
- Sub-operations use 2-space indentation
- Results and details use 4-space indentation
- Progress indicators overwrite the current line using `\r`
- Use `chalk` colors: cyan for headers, green for success, yellow for warnings, red for errors

### Error Handling
- Use the global error handler (`handleError`) for detailed stack traces
- Non-existent resource references should fail the sync with clear error messages
- GraphQL errors should include full context: operation, resource, and details

### Reference Resolution 
**CRITICAL: The entire purpose of metasync is to maintain referential integrity. NEVER skip references.**

- When a reference cannot be resolved, the sync MUST fail with a clear error explaining what's missing
- Error messages must specify what needs to be synced first (e.g., "Product 'xyz' must be synced before metaobjects")
- Variant references use composite keys: `${product_handle}::${option1}::${option2}::${option3}`
- Unknown reference types (Company, Page, etc.) should fail with clear errors, not be skipped

## Dependency Resolution

When syncing entities between Shopify stores, dependencies are matched by specific lookup fields and created if they don't exist:

### Dependency Types and Behaviors

- **Locations**: Match by `name` (exact match, case-sensitive). If not found, creates a new location with the same name.
- **Collections**: Match by `handle`. Should be created if not found.
- **Products**: Match by `handle` for references.
- **Metafields**: Match by `namespace` + `key`
- **Vendors**: Match by exact string value
- **Product Types**: Match by exact string value

### Important Principles

1. **Automatic Creation**: For critical dependencies like locations, create them automatically if they don't exist in the target store.

2. **Exact Matching Only**: Dependencies are resolved through exact field matching. No fuzzy matching or "best guess" logic.

3. **Clear Logging**: Log when dependencies are being created so users know what's happening.

### Example

If a product has inventory at location "Plant 1002" in the source store:
1. First checks if target store has a location named "Plant 1002"
2. If not found, creates a new location with that name
3. Uses the created location for inventory mapping

## Code Style Guidelines

- Do not add comments unless explicitly requested
- Keep responses concise and direct
- Prefer editing existing files over creating new ones
- Never add emojis to code unless explicitly requested

## CLI Usage Standard

### Primary CLI Invocation
**ALWAYS use `./cli.js` when running commands in the development environment.** This ensures consistency and avoids confusion with globally installed versions.

### Command Examples
```bash
# Standard usage pattern - three main commands
./cli.js sync --source demo --limit 1 --products    # Full pipeline
./cli.js ingest --products                           # Ingestion only  
./cli.js apply --products                            # Apply only

# Database management
./cli.js db info
./cli.js db reset --source demo-source --target demo-target --force
./cli.js cursor list

# GraphQL queries - ALWAYS use this instead of node -e or other methods
./cli.js graphql '<query>' -s <shop-name> --variables '<json>'
./cli.js graphql 'query { shop { name } }' -s demo-target
./cli.js graphql 'query GetProduct($handle: String!) { productByHandle(handle: $handle) { id } }' -s demo-target --variables '{"handle": "example-product"}'
```

### Why `./cli.js`?
- Ensures we're using the local development version
- Avoids conflicts with globally installed versions
- Consistent with the executable permission on the file
- Works reliably across all environments

## GraphQL Queries

**CRITICAL**: Always use the `./cli.js graphql` command for running GraphQL queries. Never use `node -e`, inline JavaScript, or other methods to execute queries.

```bash
# Simple query
./cli.js graphql 'query { shop { name } }' -s demo-target

# Query with variables
./cli.js graphql 'query GetProduct($handle: String!) { productByHandle(handle: $handle) { id title } }' -s demo-target --variables '{"handle": "example-product"}'

# Query a variant by ID
./cli.js graphql 'query GetVariant($id: ID!) { productVariant(id: $id) { id sku product { handle } } }' -s demo-target --variables '{"id": "gid://shopify/ProductVariant/123"}'

# Use --raw flag for JSON output
./cli.js graphql 'query { menus(first: 5) { edges { node { id handle } } } }' -s demo-target --raw
```

## Testing

Always test sync operations with the actual API to ensure:
- Dependency resolution works correctly
- Error messages are clear and actionable
- No fallback behavior occurs when dependencies are missing

### Running Tests

Use the CLI directly to run tests:
```bash
# Run end-to-end tests
./cli.js test:endtoend

# Run specific test suites if available
./cli.js test:<suite-name>
```

**IMPORTANT**: Always use `./cli.js test:*` commands directly. Never use `npm run test:*` commands.

### Quick Testing Commands

For quick testing without full ingestion, use the demo store as source:
```bash
# Test with a small number of products
./cli.js sync --source demo --limit 1 --products --verbose

# Full sync of all entities
./cli.js sync --source demo --verbose
```

The `--source demo` flag uses a small demo store as the source, which is much faster for testing changes.

## Base Classes Architecture

### IngestionBase (lib/base/ingestion-base.js)
**CRITICAL**: All ingestion modules MUST extend this base class. It provides:

#### Constructor
```javascript
constructor(sourceClient, database, resourceType)
```

#### Key Methods
- `getCursor()`: Retrieve saved cursor for resumption
- `saveCursor(cursor)`: Save progress for resumable operations
- `clearCursor()`: Clear saved cursor
- `fetchPage(query, variables, dataPath)`: Execute GraphQL query and navigate to data
- `processPageResults(edges, processFunc, counts)`: Process fetched items with error handling
- `paginatedFetch(query, variables, dataPath, processFunc, options)`: Handle paginated API calls with automatic cursor management

#### Usage Pattern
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

### ApplyBase (lib/base/apply-base.js)
**CRITICAL**: All apply modules MUST extend this base class. It provides:

#### Constructor
```javascript
constructor(database, targetClient, resourceType)
```

#### Key Methods
- `getCursor()`: Retrieve saved cursor for resumption
- `saveCursor(cursor)`: Save progress for resumable operations
- `clearCursor()`: Clear saved cursor
- `executeMutation(mutation, variables, options)`: Execute GraphQL mutations with error handling
- `processBatch(items, batchSize, processFunc, options)`: Process items in batches with progress tracking
- `handleUserErrors(userErrors, context)`: Handle GraphQL user errors

#### Usage Pattern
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

## Database Location and Management

### Database Path Structure
Databases are stored in the user's home directory under `.metasync/` with the naming convention:
```
~/.metasync/{source_shop_name}__to__{target_shop_name}.db
```

For example:
- `~/.metasync/demo__to__target.db` for demo → target sync
- `~/.metasync/production__to__staging.db` for production → staging sync

### Finding Database Path
Use the `db info` command to display the database path for any shop pair:
```bash
# Using default shops
metasync db info

# Specifying shops explicitly
metasync db info --source demo --target production
```

### Database Creation
- Databases are created automatically when the first sync operation runs
- The `.metasync` directory is created in the user's home directory if it doesn't exist
- SQLite with WAL mode is used for better concurrent access

## Database Schema

### Core Tables

#### id_maps
Primary mapping table for all entity relationships:
- `resource_type`: Type of resource (products, collections, etc.)
- `source_gid`: Shopify GID from source store
- `target_gid`: Shopify GID in target store
- `handle`: Handle for matching
- `aux_key`: Additional key for complex mappings (e.g., variant SKUs)

#### source_* tables
Store ingested data from source:
- `source_products`: Products with handle, JSON data
- `source_variants`: Variants with SKU, options, product relationship
- `source_collections`: Collections with handle, type
- `source_metaobjects`: Metaobjects with type, handle
- `source_metafields`: Metafields with owner, namespace, key
- `source_files`: Files with owner, URL, metadata
- `source_locations`: Locations with name

#### resource_cursors
Track sync progress for resumable operations:
- `resource_type`: Resource being synced
- `last_end_cursor`: GraphQL cursor for resumption

#### settings
Key-value store for configuration

## GraphQL Utilities

### GraphQLBuilder (lib/utils/graphql-builder.js)
Provides consistent GraphQL query/mutation construction:

#### Static Methods
- `paginationFragment()`: Standard pagination fields
- `metafieldsFragment(first)`: Metafields query fragment
- `buildQuery(name, args, fields)`: Construct queries
- `buildMutation(name, args, fields)`: Construct mutations
- `buildBatchMutation(operationName, mutationName, count, responseFields)`: Create batch mutations
- `userErrorsFragment()`: Standard error fields

### Usage Example
```javascript
const query = GraphQLBuilder.buildQuery('GetProducts', 
  { first: 'Int!', after: 'String' },
  `products(first: $first, after: $after) {
    ${GraphQLBuilder.paginationFragment()}
    edges { node { id handle } }
  }`
);
```

## Reference System

### ReferenceExtractor (lib/ingestion/reference-extractor.js)
Handles cross-entity references in metafields and metaobjects:

#### Supported Reference Types
- `file_reference` / `list.file_reference`
- `product_reference` / `list.product_reference`
- `collection_reference` / `list.collection_reference`
- `metaobject_reference` / `list.metaobject_reference`
- `variant_reference` / `list.variant_reference`
- Other reference types are logged as warnings

#### Key Methods
- `extractFromMetaobjectFields(metaobject, fields)`: Extract from metaobject
- `extractFromMetafield(ownerGid, metafield)`: Extract from metafield
- `saveReferences(references)`: Store in database

## Error Handling

### Error Types (lib/utils/error-types.js)
- `SyncError`: Base error class
- `GraphQLError`: GraphQL-specific errors
- `ValidationError`: Data validation errors
- `RateLimitError`: API rate limit errors

### Error Handler (lib/utils/error-handler.js)
- `handleError(error, operation, resource, shouldExit)`: Main error handler with detailed logging
- `handleGraphQLErrors(errors, operation, resource)`: Process GraphQL errors
- `logError(error, context)`: Formatted error output

### Error Handling Pattern
```javascript
try {
  // Operation
} catch (error) {
  handleError(error, {
    operation: 'Creating product',
    resource: product,
    details: additionalContext
  });
}
```

## Output Formatting

### OutputFormatter (lib/utils/output.js)
Consistent CLI output formatting:

#### Methods
- `phaseHeader(phase, description)`: Major phase headers
- `operationHeader(operation)`: Operation headers (cyan)
- `subOperation(text, indent)`: Sub-operation output
- `result(text, indent)`: Result details
- `success(text, indent)`: Success messages (green)
- `warning(text, indent)`: Warnings (yellow)
- `error(text, indent)`: Errors (red)
- `gray(text, indent)`: Debug/verbose output
- `progress(current, total, text)`: Progress indicators
- `batchProgress(current, total, operation)`: Batch operation progress
- `clearLine()`: Clear current line
- `completionMessage(resource, counts)`: Standardized completion messages

## File Organization

### Directory Structure
```
lib/
├── base/               # Base classes
│   ├── ingestion-base.js
│   └── apply-base.js
├── ingestion/          # Ingestion modules
│   ├── products.js
│   ├── collections.js
│   ├── files.js
│   └── reference-extractor.js
├── mapping/            # Mapping modules
│   ├── products.js
│   ├── collections.js
│   └── files.js
├── apply/              # Apply modules
│   ├── products.js
│   ├── collections.js
│   └── files.js
├── utils/              # Utilities
│   ├── output.js
│   ├── error-handler.js
│   ├── error-types.js
│   └── graphql-builder.js
├── database.js         # Database class
└── sync.js             # Main sync orchestrator
```

### Naming Conventions
- Ingestion classes: `{Resource}Ingestion extends IngestionBase`
- Apply classes: `{Resource}Apply extends ApplyBase`
- Mapper classes: `{Resource}Mapper`
- Files: lowercase with hyphens (e.g., `reference-extractor.js`)