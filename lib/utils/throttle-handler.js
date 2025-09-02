import chalk from 'chalk';

/**
 * Handle GraphQL throttling with exponential backoff
 * @param {Function} fn - The async function to execute
 * @param {Object} options - Options for throttle handling
 * @param {number} options.maxRetries - Maximum number of retries (default: 5)
 * @param {number} options.initialDelay - Initial delay in ms (default: 1000)
 * @param {number} options.maxDelay - Maximum delay in ms (default: 30000)
 * @param {boolean} options.verbose - Show detailed retry information
 * @returns {Promise} - Result of the function
 */
export async function withThrottleHandling(fn, options = {}) {
  const {
    maxRetries = 5,
    initialDelay = 1000,
    maxDelay = 30000,
    verbose = false
  } = options;
  
  let retries = 0;
  let delay = initialDelay;
  
  while (retries <= maxRetries) {
    try {
      return await fn();
    } catch (error) {
      // Check if error is due to throttling
      const isThrottled = 
        error.message?.includes('THROTTLED') ||
        error.message?.includes('Throttled') ||
        (Array.isArray(error.response?.errors) && error.response.errors.some(e => 
          e.extensions?.code === 'THROTTLED' ||
          e.message?.includes('Throttled')
        ));
      
      if (!isThrottled) {
        // Not a throttling error, throw it
        throw error;
      }
      
      if (retries >= maxRetries) {
        throw new Error(`Operation failed after ${maxRetries} retries due to throttling`);
      }
      
      retries++;
      
      if (verbose) {
        console.log(chalk.yellow(`  ⚠ Throttled. Retrying in ${delay}ms (attempt ${retries}/${maxRetries})...`));
      }
      
      // Wait with exponential backoff
      await new Promise(resolve => setTimeout(resolve, delay));
      
      // Increase delay for next retry (exponential backoff with jitter)
      delay = Math.min(delay * 2 + Math.random() * 1000, maxDelay);
    }
  }
}

/**
 * Execute multiple operations in parallel with throttle handling
 * @param {Array} items - Items to process
 * @param {Function} operation - Async function to execute for each item
 * @param {Object} options - Options for batch processing
 * @param {number} options.concurrency - Maximum concurrent operations (default: 5)
 * @param {number} options.delayBetweenBatches - Delay between batches in ms (default: 100)
 * @param {boolean} options.verbose - Show detailed progress
 * @returns {Promise<Array>} - Results for each item
 */
export async function batchWithThrottling(items, operation, options = {}) {
  const {
    concurrency = 5,
    delayBetweenBatches = 100,
    verbose = false
  } = options;
  
  const results = [];
  
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    
    if (verbose && i > 0) {
      console.log(chalk.gray(`  Processing batch ${Math.floor(i / concurrency) + 1}...`));
    }
    
    const batchPromises = batch.map((item, index) => 
      withThrottleHandling(
        () => operation(item),
        {
          maxRetries: 3,
          initialDelay: 1000 + (index * 200), // Stagger retries within batch
          verbose
        }
      ).catch(error => ({ error, item }))
    );
    
    const batchResults = await Promise.all(batchPromises);
    results.push(...batchResults);
    
    // Add delay between batches to avoid rate limiting
    if (i + concurrency < items.length) {
      await new Promise(resolve => setTimeout(resolve, delayBetweenBatches));
    }
  }
  
  return results;
}

/**
 * Create a rate-limited version of a function
 * @param {Function} fn - The function to rate limit
 * @param {number} requestsPerSecond - Maximum requests per second
 * @returns {Function} - Rate-limited version of the function
 */
export function createRateLimiter(fn, requestsPerSecond = 2) {
  const minDelay = Math.ceil(1000 / requestsPerSecond);
  let lastCallTime = 0;
  
  return async function(...args) {
    const now = Date.now();
    const timeSinceLastCall = now - lastCallTime;
    
    if (timeSinceLastCall < minDelay) {
      const delay = minDelay - timeSinceLastCall;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    
    lastCallTime = Date.now();
    return fn.apply(this, args);
  };
}