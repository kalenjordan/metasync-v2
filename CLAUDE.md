# Metasync Development Guidelines

## CLI Structure

### Phase Organization
The sync process follows three distinct phases:
1. **Ingestion**: Pull data from source store to local database
2. **Mapping**: Create mappings between source and target entities with matching handles
3. **Apply**: Push data from database to target store

### Output Formatting
- Main phase headers have no indentation
- Sub-operations use 2-space indentation
- Results and details use 4-space indentation
- Progress indicators overwrite the current line using `\r`
- Use `chalk` colors: cyan for headers, green for success, yellow for warnings, red for errors

### Error Handling
- Use the global error handler (`handleError`) for detailed stack traces
- Non-existent resource references should be skipped with warnings, not fail the sync
- GraphQL errors should include full context: operation, resource, and details

### Reference Resolution
- Variant references use composite keys: `${product_handle}::${option1}::${option2}::${option3}`
- Unknown reference types (Company, Page, etc.) are skipped with warnings
- Missing references don't block the sync - metafields are filtered out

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

## Testing

Always test sync operations with the actual API to ensure:
- Dependency resolution works correctly
- Error messages are clear and actionable
- No fallback behavior occurs when dependencies are missing

### Quick Testing Commands

For quick testing without full ingestion, use the demo store as source:
```bash
# Test with a small number of products
metasync sync products --source demo --limit 1 --verbose

# Test a specific product by handle
metasync sync products the-collection-snowboard-liquid --source demo --verbose
```

The `--source demo` flag uses a small demo store as the source, which is much faster for testing changes.