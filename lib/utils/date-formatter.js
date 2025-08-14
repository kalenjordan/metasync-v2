/**
 * Format a timestamp as relative time from now
 * @param {string|Date} timestamp - The timestamp to format
 * @returns {string} Relative time string like "5 minutes ago", "2 hours ago", "3 days ago"
 */
export function getRelativeTime(timestamp) {
  if (!timestamp) return null;
  
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const now = new Date();
  const diffMs = now - date;
  const diffSeconds = Math.floor(diffMs / 1000);
  const diffMinutes = Math.floor(diffSeconds / 60);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);
  const diffWeeks = Math.floor(diffDays / 7);
  const diffMonths = Math.floor(diffDays / 30);
  
  if (diffSeconds < 60) {
    return diffSeconds === 1 ? '1 second ago' : `${diffSeconds} seconds ago`;
  } else if (diffMinutes < 60) {
    return diffMinutes === 1 ? '1 minute ago' : `${diffMinutes} minutes ago`;
  } else if (diffHours < 24) {
    return diffHours === 1 ? '1 hour ago' : `${diffHours} hours ago`;
  } else if (diffDays < 7) {
    return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
  } else if (diffWeeks < 4) {
    return diffWeeks === 1 ? '1 week ago' : `${diffWeeks} weeks ago`;
  } else if (diffMonths < 12) {
    return diffMonths === 1 ? '1 month ago' : `${diffMonths} months ago`;
  } else {
    const diffYears = Math.floor(diffDays / 365);
    return diffYears === 1 ? '1 year ago' : `${diffYears} years ago`;
  }
}

/**
 * Format the sync completion message with optional relative time
 * @param {string} message - The base message
 * @param {string|Date} sinceTimestamp - The timestamp to show "since"
 * @param {boolean} isFresh - Whether this is a fresh sync (no resume)
 * @returns {string} Formatted message with optional "since" suffix
 */
export function formatSyncMessage(message, sinceTimestamp, isFresh = false) {
  // For fresh syncs, show "since beginning"
  if (isFresh) {
    return `${message} - since beginning`;
  }
  
  // If no timestamp, just return the message
  if (!sinceTimestamp) {
    return message;
  }
  
  // Check if it's the default 1970 date (basically a fresh sync)
  const date = sinceTimestamp instanceof Date ? sinceTimestamp : new Date(sinceTimestamp);
  if (date.getFullYear() === 1970) {
    return `${message} - since beginning`;
  }
  
  const relativeTime = getRelativeTime(sinceTimestamp);
  return relativeTime ? `${message} - since ${relativeTime}` : message;
}