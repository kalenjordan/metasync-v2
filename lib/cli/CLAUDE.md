# CLI Documentation

## CLI Structure

### Core Commands
The sync process is controlled by three main commands:
- `sync`: Run the full pipeline (ingestion + apply)
- `ingest`: Pull data from source store to local database (phase 1 only)
- `apply`: Push data from database to target store (phase 2 only)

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