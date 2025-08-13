# Metasync

CLI tool for syncing Shopify store data between shops.

## Installation

```bash
npm install
npm link
```

## Configuration

Metasync stores shop configurations in `~/metasync.yaml`. Each shop needs:
- A unique name identifier
- Shop domain (e.g., `store.myshopify.com`)
- Access token from a custom app
- Optional flags: `protected`, `defaultSource`, `defaultTarget`

## Required Shopify App Scopes

When creating a custom app in Shopify for Metasync, ensure you enable the following access scopes:

- `read_products` - Read product data from source shops
- `write_products` - Create/update products in target shops
- `read_product_listings` - Read product listings and catalog data
- `write_product_listings` - Update product listings and catalog data
- `read_product_feeds` - Read product feed configurations
- `write_product_feeds` - Update product feed configurations
- `read_inventory` - Read inventory levels from source shops
- `write_inventory` - Update inventory levels in target shops
- `read_locations` - Read location information for inventory mapping
- `write_locations` - Create locations in target shops as needed
- `read_metaobjects` - Read metaobject entries
- `write_metaobjects` - Create/update metaobject entries
- `read_metaobject_definitions` - Read metaobject type definitions
- `write_metaobject_definitions` - Create/update metaobject type definitions
- `read_files` - Read file references for metafield mappings
- `write_files` - Upload files when referenced in metafields
- `read_shipping` - Read shipping profiles and settings
- `write_shipping` - Update shipping profiles and settings

## Usage

### Add a Shop

```bash
metasync add-shop
```

Interactive prompts will guide you through adding:
- Shop name (identifier)
- Shop domain
- Access token
- Protected status (prevents accidental writes)

### List Configured Shops

```bash
metasync list
```

Shows all configured shops with their domains and status flags.

### Sync Data

```bash
# Full sync (all resources)
metasync sync

# Specify source and target
metasync sync -s source-shop -t target-shop

# Sync specific resource types
metasync sync products
metasync sync collections
metasync sync metaobjects

# Fresh sync (ignore resume points)
metasync sync --fresh

# Limit number of items (products/collections)
metasync sync -l 10

# Verbose output
metasync sync -v
```

### Three-Phase Sync Process

```bash
# Run individual phases
metasync ingest    # Phase 1: Pull from source to database
metasync map       # Phase 2: Map IDs between stores
metasync apply     # Phase 3: Push from database to target

# Resume a previous sync
metasync sync apply
```

### Check Sync Status

```bash
# Check default target shop
metasync status

# Check specific shop
metasync status -s shop-name

# Show more recent products
metasync status -l 10
```

### Testing

```bash
# Run end-to-end test with demo stores
metasync test

# The test will:
# 1. Clean up the target store
# 2. Reset the database
# 3. Run a full sync
# 4. Verify the synced data
```

## Features

- **Comprehensive Sync**: Products, collections, metafields, metaobjects, and their definitions
- **Smart Reference Mapping**: Automatically translates GID references between stores
- **Three-Phase Architecture**: Ingestion → Mapping → Apply for reliable, resumable syncs
- **Inventory Sync**: Maintains inventory quantities across multiple locations
- **Dependency Resolution**: Automatically creates missing locations and maps entities
- **Metafield Support**: Full support for all metafield types including references
- **Protection**: Prevents accidental writes to protected shops
- **Batch Processing**: Efficiently processes large catalogs with automatic pagination
- **Resume Capability**: Pick up where you left off if a sync is interrupted
- **Error Recovery**: Clear error messages and ability to retry failed operations

## Configuration File Format

```yaml
- name: source-shop
  domain: source.myshopify.com
  accessToken: shpat_xxxxx
  defaultSource: true

- name: target-shop
  domain: target.myshopify.com
  accessToken: shpat_xxxxx
  defaultTarget: true
  protected: false  # Must be explicitly false to allow writes
```

## Important Notes

1. **Location Matching**: Locations are matched by exact name. Missing locations are automatically created in the target store.
2. **Protected Shops**: Shops are protected by default unless explicitly set to `protected: false`
3. **Reference Types**: Most reference types are supported (products, variants, collections, metaobjects). Company references are skipped as they cannot be mapped between stores.
4. **Query Limits**: Large catalogs are automatically paginated to respect Shopify API limits
5. **Metafield Definitions**: Must exist in the target store before syncing products that use them
6. **Inventory**: Requires separate API calls after product sync (noted in sync output)

## Troubleshooting

### "Location not found" errors
Ensure the target shop has locations with the exact same names as the source shop.

### "Access denied" errors
Verify your access token has all required scopes listed above.

### Query cost exceeded errors
The tool automatically limits batch sizes, but very complex products may still exceed limits. Use the `-l` flag to sync fewer products at once.
