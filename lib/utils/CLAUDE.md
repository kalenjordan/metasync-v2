# Utilities Documentation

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

## Naming Conventions
- Files: lowercase with hyphens (e.g., `reference-extractor.js`)