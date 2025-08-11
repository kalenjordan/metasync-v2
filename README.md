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

### Required Scopes
- `read_products` - Read product data from source shops
- `write_products` - Create/update products in target shops  
- `read_locations` - Read location information for inventory mapping
- `write_locations` - Create locations in target shops as needed
- `read_inventory` - Read inventory levels from source shops
- `write_inventory` - Update inventory levels in target shops

### Optional Scopes (for future features)
- `read_collections` - If syncing collection associations
- `write_collections` - If creating collections in target shops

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

### Sync Products

```bash
# Using default source and target
metasync sync

# Specify source and target
metasync sync -s source-shop -t target-shop

# Limit number of products
metasync sync -l 10

# Verbose output
metasync sync -v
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

## Features

- **Smart Dependency Resolution**: Automatically maps locations between shops by exact name matching
- **Inventory Sync**: Maintains inventory quantities and location associations
- **Product Tagging**: Tags synced products with `metasync` for easy tracking
- **Protection**: Prevents accidental writes to protected shops
- **Batch Processing**: Efficiently processes products in batches
- **Error Handling**: Clear error messages when dependencies cannot be resolved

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

1. **Location Matching**: Products with inventory require exact location name matches between source and target shops
2. **Protected Shops**: Shops are protected by default unless explicitly set to `protected: false`
3. **Query Limits**: Large product catalogs are automatically paginated to respect Shopify API limits

## Troubleshooting

### "Location not found" errors
Ensure the target shop has locations with the exact same names as the source shop.

### "Access denied" errors  
Verify your access token has all required scopes listed above.

### Query cost exceeded errors
The tool automatically limits batch sizes, but very complex products may still exceed limits. Use the `-l` flag to sync fewer products at once.