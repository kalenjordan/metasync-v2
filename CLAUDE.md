# Metasync Development Guidelines

## Claude Code Whitelist

The following commands are whitelisted for Claude Code to run without asking permission:
- `Bash(./cli.js *)` - Allow all ./cli.js commands with any arguments

## Architecture Overview

Metasync is a three-phase synchronization system for Shopify stores built on a modular architecture with base classes, database-backed state management, and resumable operations.

### Core Components
- **Base Classes**: `IngestionBase`, `ApplyBase` provide common functionality - see `lib/base/CLAUDE.md`
- **Database**: SQLite with comprehensive schema - see `lib/CLAUDE.md`
- **GraphQL Utilities**: Consistent query/mutation construction - see `lib/utils/CLAUDE.md`
- **Reference System**: Cross-entity reference extraction - see `lib/ingestion/CLAUDE.md`
- **Error Handling**: Structured error types - see `lib/utils/CLAUDE.md`
- **Output Formatting**: Consistent CLI output - see `lib/utils/CLAUDE.md`

## Module-Specific Documentation

- **Base Classes**: `lib/base/CLAUDE.md` - IngestionBase and ApplyBase documentation
- **Ingestion**: `lib/ingestion/CLAUDE.md` - Ingestion phase, reference resolution, dependency handling
- **Apply**: `lib/apply/CLAUDE.md` - Apply phase, mutation patterns, mapping creation
- **Utils**: `lib/utils/CLAUDE.md` - GraphQL builder, error handling, output formatting
- **CLI**: `lib/cli/CLAUDE.md` - Command structure, GraphQL queries, testing
- **Database**: `lib/CLAUDE.md` - Schema, location, management

## Code Style Guidelines

- Do not add comments unless explicitly requested
- Keep responses concise and direct
- Prefer editing existing files over creating new ones
- Never add emojis to code unless explicitly requested

## CLI Usage Standard

**ALWAYS use `./cli.js` when running commands in the development environment.**
For detailed CLI documentation, see `lib/cli/CLAUDE.md`

### Quick Examples
```bash
./cli.js sync --source demo --limit 1 --products    # Full pipeline
./cli.js ingest --products                           # Ingestion only
./cli.js apply --products                            # Apply only
./cli.js graphql '<query>' -s <shop-name>           # GraphQL queries
```


## File Organization

### Directory Structure
```
lib/
├── base/               # Base classes (see lib/base/CLAUDE.md)
├── ingestion/          # Ingestion modules (see lib/ingestion/CLAUDE.md)
├── apply/              # Apply modules (see lib/apply/CLAUDE.md)
├── utils/              # Utilities (see lib/utils/CLAUDE.md)
├── cli/                # CLI commands (see lib/cli/CLAUDE.md)
├── mapping/            # Mapping modules
├── database.js         # Database class (see lib/CLAUDE.md)
└── sync.js             # Main sync orchestrator
```

Each directory contains its own CLAUDE.md file with specific documentation for that module.

## Configuration System

Metasync uses YAML configuration files to manage shop credentials and settings. Configuration supports both global and local scopes.

### Configuration File Locations
- **Global**: `~/metasync.yaml` - System-wide shop configurations
- **Local**: `.metasync.yaml` - Project-specific overrides (merged with global)

### Configuration Structure

Two supported formats:

#### Format 1: Simple Array (Most Common)
```yaml
- name: demo-store
  domain: demo-store.myshopify.com
  accessToken: shpat_xxxxx
  defaultSource: true
  protected: true

- name: target-store
  domain: target-store.myshopify.com
  accessToken: shpat_xxxxx
  defaultTarget: true
  protected: false
  canDestroy: true  # Allow delete/reset operations with --force flag
```

#### Format 2: Object Structure
```yaml
shops:
  - name: source-shop
    domain: source.myshopify.com
    accessToken: shpat_xxxxx
    defaultSource: true

  - name: target-shop
    domain: target.myshopify.com
    accessToken: shpat_xxxxx
    defaultTarget: true
    protected: false

defaultSource: source-shop
defaultTarget: target-shop
```

### Shop Configuration Fields

#### Required Fields
- `name`: Unique identifier for the shop
- `domain`: Full Shopify domain (e.g., `store.myshopify.com`)
- `accessToken`: Custom app access token with required scopes

#### Optional Fields
- `defaultSource`: `true` - Shop used as default source for syncs
- `defaultTarget`: `true` - Shop used as default target for syncs
- `protected`: `false` - Must be explicitly false to allow writes (default: true)
- `canDestroy`: `true` - Higher-level permission for delete/reset operations (default: false)

### Configuration Management
- Configuration is loaded via `lib/config.js`
- Local configs merge with and override global configs
- Array format is automatically converted to object format internally
- See `metasync.example.yaml` for a complete reference

### Required Shopify Scopes
Custom apps must have these scopes for full functionality:
- `read_products`, `write_products`
- `read_product_listings`, `write_product_listings`
- `read_inventory`, `write_inventory`
- `read_locations`, `write_locations`
- `read_metaobjects`, `write_metaobjects`
- `read_metaobject_definitions`, `write_metaobject_definitions`
- `read_files`, `write_files`
