import chalk from 'chalk';

/**
 * Manages adaptive batch sizing based on Shopify API cost and throttle feedback
 * Automatically adjusts batch size to maximize throughput while avoiding rate limits
 */
export class AdaptiveBatchManager {
  constructor(options = {}) {
    // Configuration
    this.minBatchSize = options.minBatchSize || 5;
    this.maxBatchSize = options.maxBatchSize || 200;
    this.initialBatchSize = options.initialBatchSize || 50;
    this.verbose = options.verbose || false;
    
    // Current state
    this.currentBatchSize = this.initialBatchSize;
    this.lastThrottleStatus = null;
    this.lastQueryCost = null;
    this.consecutiveSuccesses = 0;
    this.consecutiveThrottles = 0;
    
    // Adjustment factors
    this.scaleUpFactor = 1.5;    // Increase by 50% when safe
    this.scaleDownFactor = 0.5;  // Decrease by 50% when throttled
    this.cautionThreshold = 0.3; // Start being cautious at 30% capacity
    this.safeThreshold = 0.7;    // Safe to scale up at 70% capacity
  }
  
  /**
   * Update metrics based on API response
   * @param {Object} response - The API response or error
   * @returns {Object} Extracted metrics
   */
  updateMetrics(response) {
    let metrics = {
      cost: null,
      throttleStatus: null,
      isThrottled: false
    };
    
    // Extract from successful response
    if (response?.extensions?.cost) {
      const cost = response.extensions.cost;
      metrics.cost = {
        requested: cost.requestedQueryCost || 0,
        actual: cost.actualQueryCost || 0
      };
      
      if (cost.throttleStatus) {
        metrics.throttleStatus = {
          currentlyAvailable: cost.throttleStatus.currentlyAvailable,
          maximumAvailable: cost.throttleStatus.maximumAvailable,
          restoreRate: cost.throttleStatus.restoreRate || 500
        };
        metrics.isThrottled = cost.throttleStatus.currentlyAvailable === 0;
      }
    }
    
    // Extract from error response
    if (response?.response?.extensions?.cost) {
      const cost = response.response.extensions.cost;
      metrics.cost = {
        requested: cost.requestedQueryCost || 0,
        actual: cost.actualQueryCost || 0
      };
      
      if (cost.throttleStatus) {
        metrics.throttleStatus = {
          currentlyAvailable: cost.throttleStatus.currentlyAvailable,
          maximumAvailable: cost.throttleStatus.maximumAvailable,
          restoreRate: cost.throttleStatus.restoreRate || 500
        };
        metrics.isThrottled = cost.throttleStatus.currentlyAvailable === 0;
      }
    }
    
    // Check for throttle error messages or GraphQL throttle errors
    if (response?.message?.includes('Throttled')) {
      metrics.isThrottled = true;
    }
    
    // Check for cost exceeded errors (treat as throttle for batch reduction)
    if (response?.message?.includes('MAX_COST_EXCEEDED') || 
        response?.message?.includes('exceeds the single query max cost limit')) {
      metrics.isThrottled = true;
    }
    
    // Check GraphQL errors for throttle
    if (response?.graphQLErrors?.some(e => e.extensions?.code === 'THROTTLED')) {
      metrics.isThrottled = true;
    }
    
    // Update internal state
    if (metrics.throttleStatus) {
      this.lastThrottleStatus = metrics.throttleStatus;
    }
    if (metrics.cost) {
      this.lastQueryCost = metrics.cost.actual || metrics.cost.requested;
    }
    
    return metrics;
  }
  
  /**
   * Calculate the next batch size based on current metrics
   * @param {Object} metrics - Current API metrics
   * @returns {number} Recommended batch size
   */
  calculateNextBatchSize(metrics) {
    const previousSize = this.currentBatchSize;
    let newSize = previousSize;
    
    if (metrics.isThrottled) {
      newSize = this._handleThrottledState(previousSize);
    } else if (metrics.throttleStatus) {
      newSize = this._handleAvailableCapacity(metrics.throttleStatus, previousSize);
    } else {
      this._handleNoMetricsAvailable();
    }
    
    this.currentBatchSize = newSize;
    return newSize;
  }

  /**
   * Handle aggressive scale down when throttled
   * @param {number} previousSize - Current batch size
   * @returns {number} New scaled down batch size
   */
  _handleThrottledState(previousSize) {
    this.consecutiveThrottles++;
    this.consecutiveSuccesses = 0;
    
    const newSize = this._calculateScaledSize(previousSize, this.scaleDownFactor);
    this._logBatchSizeChange(previousSize, newSize, 'throttled');
    
    return newSize;
  }

  /**
   * Handle capacity-based scaling decisions
   * @param {Object} throttleStatus - API throttle status
   * @param {number} previousSize - Current batch size
   * @returns {number} New batch size based on capacity
   */
  _handleAvailableCapacity(throttleStatus, previousSize) {
    const { currentlyAvailable, maximumAvailable } = throttleStatus;
    const availableRatio = currentlyAvailable / maximumAvailable;
    
    this.consecutiveThrottles = 0;
    
    if (this._shouldScaleDown(availableRatio)) {
      return this._scaleDownForLowCapacity(previousSize, availableRatio);
    }
    
    if (this._shouldScaleUp(availableRatio)) {
      return this._scaleUpForHighCapacity(previousSize, availableRatio);
    }
    
    this.consecutiveSuccesses++;
    return previousSize;
  }

  /**
   * Check if batch size should be scaled down due to low capacity
   * @param {number} availableRatio - Ratio of available to maximum capacity
   * @returns {boolean} True if should scale down
   */
  _shouldScaleDown(availableRatio) {
    return availableRatio < this.cautionThreshold;
  }

  /**
   * Check if batch size should be scaled up due to high capacity and stability
   * @param {number} availableRatio - Ratio of available to maximum capacity
   * @returns {boolean} True if should scale up
   */
  _shouldScaleUp(availableRatio) {
    return availableRatio > this.safeThreshold && this.consecutiveSuccesses >= 3;
  }

  /**
   * Scale down batch size for low capacity
   * @param {number} previousSize - Current batch size
   * @param {number} availableRatio - Ratio of available capacity
   * @returns {number} Scaled down batch size
   */
  _scaleDownForLowCapacity(previousSize, availableRatio) {
    this.consecutiveSuccesses = 0;
    const newSize = this._calculateScaledSize(previousSize, 0.7);
    this._logBatchSizeChange(previousSize, newSize, 'low-capacity', availableRatio);
    return newSize;
  }

  /**
   * Scale up batch size for high capacity
   * @param {number} previousSize - Current batch size
   * @param {number} availableRatio - Ratio of available capacity
   * @returns {number} Scaled up batch size
   */
  _scaleUpForHighCapacity(previousSize, availableRatio) {
    const newSize = this._calculateScaledSize(previousSize, this.scaleUpFactor);
    this._logBatchSizeChange(previousSize, newSize, 'high-capacity', availableRatio);
    return newSize;
  }

  /**
   * Handle case when no metrics are available
   */
  _handleNoMetricsAvailable() {
    this.consecutiveSuccesses++;
  }

  /**
   * Calculate scaled size with bounds checking
   * @param {number} currentSize - Current batch size
   * @param {number} scaleFactor - Factor to scale by
   * @returns {number} New size within bounds
   */
  _calculateScaledSize(currentSize, scaleFactor) {
    const scaledSize = Math.floor(currentSize * scaleFactor);
    return Math.max(this.minBatchSize, Math.min(this.maxBatchSize, scaledSize));
  }

  /**
   * Log batch size changes with appropriate context
   * @param {number} previousSize - Previous batch size
   * @param {number} newSize - New batch size
   * @param {string} reason - Reason for change
   * @param {number} [availableRatio] - Optional capacity ratio for context
   */
  _logBatchSizeChange(previousSize, newSize, reason, availableRatio) {
    if (!this.verbose || newSize === previousSize) {
      return;
    }

    const capacityPercent = availableRatio ? Math.round(availableRatio * 100) : null;

    switch (reason) {
      case 'throttled':
        console.log(chalk.yellow(`    ⚠ Throttled! Reducing batch size from ${previousSize} to ${newSize}`));
        break;
      case 'low-capacity':
        console.log(chalk.yellow(`    ⚠ API capacity low (${capacityPercent}%). Reducing batch size to ${newSize}`));
        break;
      case 'high-capacity':
        console.log(chalk.green(`    ✓ API capacity healthy (${capacityPercent}%). Increasing batch size to ${newSize}`));
        break;
    }
  }
  
  /**
   * Get wait time if throttled
   * @param {Object} metrics - Current API metrics
   * @returns {number} Milliseconds to wait (0 if not throttled)
   */
  getWaitTime(metrics) {
    if (!metrics.isThrottled) {
      return 0;
    }
    
    // Use restore rate if available, otherwise exponential backoff
    if (metrics.throttleStatus?.restoreRate) {
      return metrics.throttleStatus.restoreRate;
    }
    
    // Exponential backoff based on consecutive throttles
    const baseWait = 1000; // 1 second base
    const maxWait = 30000; // 30 seconds max
    const waitTime = Math.min(maxWait, baseWait * Math.pow(2, this.consecutiveThrottles - 1));
    
    if (this.verbose) {
      console.log(chalk.yellow(`    ⏳ Waiting ${waitTime}ms before retry...`));
    }
    
    return waitTime;
  }
  
  /**
   * Process a batch response and adapt batch size
   * @param {Object} response - API response or error
   * @returns {Object} Adaptation result with next batch size and wait time
   */
  async adapt(response) {
    const metrics = this.updateMetrics(response);
    const nextBatchSize = this.calculateNextBatchSize(metrics);
    const waitTime = this.getWaitTime(metrics);
    
    // If we need to wait, do so
    if (waitTime > 0) {
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
    
    return {
      nextBatchSize,
      waitTime,
      metrics,
      isThrottled: metrics.isThrottled,
      shouldContinue: !metrics.isThrottled || this.consecutiveThrottles < 5
    };
  }
  
  /**
   * Get current batch size
   * @returns {number} Current batch size
   */
  getBatchSize() {
    return this.currentBatchSize;
  }
  
  /**
   * Reset to initial state
   */
  reset() {
    this.currentBatchSize = this.initialBatchSize;
    this.lastThrottleStatus = null;
    this.lastQueryCost = null;
    this.consecutiveSuccesses = 0;
    this.consecutiveThrottles = 0;
  }
  
  /**
   * Get current status for logging
   * @returns {Object} Current status
   */
  getStatus() {
    return {
      currentBatchSize: this.currentBatchSize,
      lastThrottleStatus: this.lastThrottleStatus,
      lastQueryCost: this.lastQueryCost,
      consecutiveSuccesses: this.consecutiveSuccesses,
      consecutiveThrottles: this.consecutiveThrottles
    };
  }
}