export class SyncError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SyncError';
    this.details = details;
  }
}

export class GraphQLError extends SyncError {
  constructor(message, operation, variables = {}, response = null) {
    super(message, { operation, variables, response });
    this.name = 'GraphQLError';
  }
}

export class ValidationError extends SyncError {
  constructor(message, field, value) {
    super(message, { field, value });
    this.name = 'ValidationError';
  }
}

export class RateLimitError extends SyncError {
  constructor(message, retryAfter = null) {
    super(message, { retryAfter });
    this.name = 'RateLimitError';
  }
}

export class ConfigurationError extends SyncError {
  constructor(message, config = {}) {
    super(message, { config });
    this.name = 'ConfigurationError';
  }
}

export class DatabaseError extends SyncError {
  constructor(message, query = null) {
    super(message, { query });
    this.name = 'DatabaseError';
  }
}

export class UserWorkflowError extends SyncError {
  constructor(message, details = {}) {
    super(message, details);
    this.name = 'UserWorkflowError';
  }
}