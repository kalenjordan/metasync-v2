import chalk from 'chalk';
import { 
  SyncError, 
  GraphQLError, 
  ValidationError, 
  RateLimitError,
  UserWorkflowError
} from './error-types.js';

// Re-export for backward compatibility
export { 
  SyncError, 
  GraphQLError, 
  ValidationError, 
  RateLimitError,
  UserWorkflowError
};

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
    console.error(chalk.yellow('\nResource: '));
    console.error(chalk.gray(JSON.stringify(context.resource, null, 2)));
  }
  
  // Stack trace with syntax highlighting (skip for UserWorkflowError)
  if (error.stack && error.name !== 'UserWorkflowError') {
    console.error(chalk.yellow('\nStack trace:'));
    const stackLines = error.stack.split('\n').slice(1); // Skip first line (error message)
    stackLines.forEach(line => {
      // Parse stack trace line
      const trimmed = line.trim();
      
      // Match "at FunctionName (file:///path/to/file.js:line:column)"
      const match = trimmed.match(/^at\s+([^\s(]+)?\s*\(?(.*?)\)?$/);
      
      if (match) {
        const [, functionName, location] = match;
        
        // Parse file location
        const fileMatch = location.match(/^(.*?):(\d+):(\d+)$/);
        
        if (fileMatch) {
          const [, filePath, lineNum, colNum] = fileMatch;
          
          // Clean up file:// prefix if present
          const cleanPath = filePath.replace('file://', '');
          
          // Format with colors
          const formattedLine = [
            chalk.red('at'),
            functionName ? chalk.cyan(functionName) : '',
            chalk.gray('(') + chalk.blue(cleanPath) + chalk.yellow(':' + lineNum) + chalk.gray(':' + colNum + ')')
          ].filter(Boolean).join(' ');
          
          console.error('  ' + formattedLine);
        } else if (location) {
          // Fallback for non-standard format
          console.error('  ' + chalk.red('at') + ' ' + 
                       (functionName ? chalk.cyan(functionName) + ' ' : '') + 
                       chalk.gray('(' + location + ')'));
        } else {
          // Just the function name
          console.error('  ' + chalk.red('at') + ' ' + chalk.cyan(functionName || trimmed));
        }
      } else {
        // Fallback for lines that don't match the pattern
        console.error(chalk.gray('  ' + trimmed));
      }
    });
  }
  
  // Details at the end
  if (context.details) {
    console.error(chalk.yellow('\nDetails:'));
    
    // Show variables separately if present
    if (context.details.variables) {
      console.error(chalk.yellow('\nVariables passed to mutation:'));
      console.error(chalk.gray(JSON.stringify(context.details.variables, null, 2)));
    }
    
    // Show the rest of the details
    const detailsToShow = { ...context.details };
    delete detailsToShow.variables; // Remove variables since we showed them above
    
    if (Object.keys(detailsToShow).length > 0) {
      if (typeof detailsToShow === 'object') {
        console.error(chalk.gray(JSON.stringify(detailsToShow, null, 2)));
      } else {
        console.error(chalk.gray(detailsToShow));
      }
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
        throw new GraphQLError(
          `GraphQL error during ${operation}: ${errorResult.message}`,
          operation,
          variables,
          error.response
        );
      }
      
      return { error: errorResult };
    }
    
    // Check for rate limiting
    if (error.message?.includes('rate limit') || error.message?.includes('throttled')) {
      const retryAfter = error.response?.headers?.['retry-after'];
      throw new RateLimitError(
        `Rate limit exceeded during ${operation}`,
        retryAfter
      );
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