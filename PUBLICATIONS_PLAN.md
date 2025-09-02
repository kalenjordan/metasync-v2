# Product Publications Implementation Plan

## Overview
Add support for syncing product publication status between Shopify stores. Store publication data in product JSON and use a publications mapping table.

## Architecture Decision
Instead of creating a separate `source_product_publications` junction table, we'll store publication data directly in the product's JSON. This simplifies the schema and follows the existing pattern where detailed data is stored in JSON while only key fields needed for lookups are extracted to columns.

## Implementation Steps

### 1. Database Schema Updates
**File**: `lib/database.js`

Add a new table to store publication data from the source store:

```sql
CREATE TABLE IF NOT EXISTS source_publications (
  source_gid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  auto_publish BOOLEAN,
  supports_future_publishing BOOLEAN,
  json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_source_publications_name 
  ON source_publications(name);
```

### 2. Publications Ingestion
**New File**: `lib/ingestion/publications.js`

Create a new ingestion class for publications:
- Extend `IngestionBase`
- Query all publications from source store using GraphQL
- Store in `source_publications` table
- Key fields: `name` (for mapping), `auto_publish`, `supports_future_publishing`

GraphQL Query:
```graphql
query GetPublications($first: Int!, $after: String) {
  publications(first: $first, after: $after) {
    edges {
      node {
        id
        name
        autoPublish
        supportsFuturePublishing
        catalog {
          id
          title
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
```

### 3. Product Ingestion Enhancement
**File**: `lib/ingestion/products.js`

Modify the `GET_PRODUCTS_WITH_METAFIELDS` query to include publication data:

```graphql
resourcePublicationsV2(first: 10, onlyPublished: false) {
  edges {
    node {
      isPublished
      publication {
        id
        name
      }
      publishDate
    }
  }
}
```

The publication data will be stored as part of the product's JSON in `source_products` table. No separate table needed.

### 4. Publications Apply
**New File**: `lib/apply/publications.js`

Create a class to handle publication mapping:
- Query target store publications
- Create mapping between source and target publication IDs based on name
- Store mappings in `id_maps` table (resource_type: 'publications', handle: publication name)
- Return mapping for use by products apply

Key methods:
- `apply()`: Creates publication mappings
- `getPublicationMapping()`: Returns source→target ID mapping

### 5. Product Apply Enhancement
**File**: `lib/apply/products.js`

After successfully creating/updating a product:

1. Extract publication data from product JSON
2. Look up target publication IDs using the mapping from `PublicationsApply`
3. For each publication the product should be published to:
   - Use `publishablePublish` mutation
   - Include publish date if specified
   - Skip if target publication doesn't exist (with warning)

```graphql
mutation PublishProduct($id: ID!, $input: [PublicationInput!]!) {
  publishablePublish(id: $id, input: $input) {
    publishable {
      ... on Product {
        id
        handle
      }
    }
    userErrors {
      field
      message
    }
  }
}
```

### 6. CLI Integration

**File**: `lib/sync-operations.js`
- Add publications to `parseResourceTypes()` function
- Add publications to cursor clearing logic

**File**: `lib/ingestion.js`
- Import `PublicationsIngestion`
- Add publications to `bulkIngest()` method
- Ensure publications are ingested before products

**File**: `lib/apply-operations.js` (or relevant apply orchestrator)
- Import `PublicationsApply`
- Apply publications before products to establish mappings

## Implementation Order

1. Database schema update
2. Publications ingestion
3. Product query enhancement (add publication data)
4. Publications apply (mapping)
5. Product apply enhancement (publishing)
6. CLI integration
7. Testing

## Testing Plan

1. Test with stores that have matching publications
2. Test with stores that have different publications
3. Test with products that have future publish dates
4. Test resumability (cursor-based pagination)

## Benefits of This Approach

- **Simpler Schema**: No junction table needed
- **Consistency**: Follows existing pattern of JSON storage with extracted key fields
- **Debugging**: Publication data stays with product for easier troubleshooting
- **Flexibility**: Easy to extend with additional publication fields if needed
- **Performance**: Single query for product includes publication data