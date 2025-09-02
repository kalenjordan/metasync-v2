# Ingestion Module Guidelines

## Phase Organization
The ingestion phase pulls data from source store to local database. This is phase 1 of the sync process.

## Reference Resolution 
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
- Non-existent resource references should fail the sync with clear error messages
- GraphQL errors should include full context: operation, resource, and details