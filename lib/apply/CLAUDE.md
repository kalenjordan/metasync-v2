# Apply Module Guidelines

## Phase Organization
The apply phase pushes data from database to target store. This is phase 2 of the sync process and automatically creates mappings as needed.

## Apply Operation Standards

### Error Handling
- Use the global error handler (`handleError`) for detailed stack traces
- GraphQL errors should include full context: operation, resource, and details
- Non-existent resource references should fail the sync with clear error messages

### Mutation Patterns
- Always use `executeMutation()` from ApplyBase for single mutations
- Use `processBatch()` for batch operations with progress tracking
- Handle GraphQL user errors with `handleUserErrors()`

### Mapping Creation
- Mappings are created automatically as resources are applied to target store
- Use `id_maps` table to track source → target GID relationships
- Include handles and auxiliary keys for reference resolution

## Output Formatting for Apply Operations
- Main phase headers have no indentation
- Sub-operations use 2-space indentation  
- Results and details use 4-space indentation
- Progress indicators overwrite the current line using `\r`
- Use `chalk` colors: cyan for headers, green for success, yellow for warnings, red for errors

## Mapper Classes
- Mapper classes: `{Resource}Mapper`
- Responsible for transforming data from source format to target format
- Handle field mapping and data transformation