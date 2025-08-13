import chalk from 'chalk';

export class SyncError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SyncError';
    this.details = details;
    this.timestamp = new Date().toISOString();
  }
}

export function handleGraphQLErrors(errors, operation, resource = null) {
  // Check for non-critical errors that should be warnings
  if (errors.some(e => e.message.includes('Limit of') && e.message.includes('pinned'))) {
    return { type: 'warning', message: 'Pin limit reached', silent: true };
  }
  
  if (errors.some(e => e.message.includes('already exists') || e.message.includes('duplicate') || e.message.includes('in use'))) {
    return { type: 'skip', message: 'Already exists' };
  }
  
  if (errors.some(e => e.message.includes('Access denied') || e.field?.includes('ACCESS_DENIED'))) {
    return { type: 'skip', message: 'Access denied' };
  }
  
  // This is a real error that should stop execution
  return { 
    type: 'error', 
    message: errors.map(e => e.message).join(', '),
    errors: errors
  };
}

export function logError(error, context = {}) {
  // Clear any progress line
  process.stdout.write('\r' + ' '.repeat(80) + '\r');
  
  console.error(chalk.red('\n════════════════════════════════════════════════════════'));
  console.error(chalk.red.bold('❌ SYNC ERROR'));
  console.error(chalk.red('════════════════════════════════════════════════════════'));
  
  // Main error message
  console.error(chalk.red.bold('\nError: ') + chalk.red(error.message));
  
  // Context information
  if (context.operation) {
    console.error(chalk.yellow('\nOperation: ') + context.operation);
  }
  
  if (context.resource) {
    console.error(chalk.yellow('Resource: ') + JSON.stringify(context.resource, null, 2));
  }
  
  // Stack trace
  if (error.stack) {
    console.error(chalk.yellow('\nStack Trace:'));
    const stackLines = error.stack.split('\n').slice(1); // Skip first line (error message)
    stackLines.forEach(line => {
      console.error(chalk.gray(line));
    });
  }
  
  // Details at the end
  if (context.details) {
    console.error(chalk.yellow('\nDetails:'));
    if (typeof context.details === 'object') {
      console.error(chalk.gray(JSON.stringify(context.details, null, 2)));
    } else {
      console.error(chalk.gray(context.details));
    }
  }
  
  console.error(chalk.red('\n════════════════════════════════════════════════════════'));
  console.error(chalk.cyan('\n🛑 Stopping sync due to error.'));
  console.error(chalk.cyan('   Fix the issue and resume with:'));
  console.error(chalk.cyan.bold('   metasync sync apply\n'));
}

export function handleError(error, operation, resource = null, shouldExit = true) {
  const context = {
    operation,
    resource: resource ? {
      type: resource.constructor?.name || typeof resource,
      handle: resource.handle,
      id: resource.id,
      name: resource.name || resource.title
    } : null,
    details: error.details || error.response?.errors || null
  };
  
  logError(error, context);
  error.logged = true; // Mark as logged to prevent duplicate logging
  
  if (shouldExit) {
    process.exit(1);
  } else {
    throw error; // Re-throw for caller to handle if needed
  }
}

export function wrapAsync(fn, operationName) {
  return async function(...args) {
    try {
      return await fn.apply(this, args);
    } catch (error) {
      handleError(error, operationName, args[0]);
    }
  };
}

// Helper to safely execute GraphQL requests with proper error handling
export async function safeGraphQLRequest(client, query, variables, operation) {
  try {
    return await client.request(query, { variables });
  } catch (error) {
    // Check if it's a GraphQL error with proper structure
    if (error.response?.errors) {
      const errorResult = handleGraphQLErrors(error.response.errors, operation);
      
      if (errorResult.type === 'error') {
        throw new SyncError(
          `GraphQL error during ${operation}: ${errorResult.message}`,
          { 
            graphqlErrors: errorResult.errors,
            variables,
            query: query.split('\n').slice(0, 3).join(' ').trim() // First 3 lines of query
          }
        );
      }
      
      return { error: errorResult };
    }
    
    // Network or other error
    throw new SyncError(
      `Request failed during ${operation}: ${error.message}`,
      { 
        originalError: error.message,
        variables,
        operation 
      }
    );
  }
}