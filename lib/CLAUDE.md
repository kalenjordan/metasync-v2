# Database Documentation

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
- `source_menus`: Navigation menus with handle

#### resource_cursors
Track sync progress for resumable operations:
- `resource_type`: Resource being synced
- `last_end_cursor`: GraphQL cursor for resumption

#### settings
Key-value store for configuration