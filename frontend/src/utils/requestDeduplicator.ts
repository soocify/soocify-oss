/**
 * Request Deduplicator
 * Prevents duplicate API requests within a short time window
 * If multiple components request the same data simultaneously,
 * only one request is made and the response is shared
 */

interface PendingRequest {
  promise: Promise<any>;
  timestamp: number;
}

class RequestDeduplicator {
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private readonly DEDUPE_WINDOW = 500; // 500ms window for deduplication

  /**
   * Deduplicate a request based on a unique key
   * @param key - Unique identifier for the request (e.g., 'get-clients' or 'get-posts-{params}')
   * @param requestFn - Function that executes the actual request
   * @returns Promise that resolves to the request result
   */
  async deduplicate<T>(key: string, requestFn: () => Promise<T>): Promise<T> {
    const pending = this.pendingRequests.get(key);
    const now = Date.now();

    // Return existing request if within dedupe window
    if (pending && now - pending.timestamp < this.DEDUPE_WINDOW) {
      if (process.env.NODE_ENV === 'development') {
        console.log(`[RequestDeduplicator] Reusing pending request: ${key}`);
      }
      return pending.promise as Promise<T>;
    }

    // Create new request
    if (process.env.NODE_ENV === 'development') {
      console.log(`[RequestDeduplicator] Creating new request: ${key}`);
    }

    const promise = requestFn().finally(() => {
      // Clean up after request completes
      this.pendingRequests.delete(key);
    });

    this.pendingRequests.set(key, { promise, timestamp: now });
    return promise;
  }

  /**
   * Clear all pending requests (useful for cleanup or testing)
   */
  clear() {
    this.pendingRequests.clear();
  }

  /**
   * Clear a specific pending request
   */
  clearKey(key: string) {
    this.pendingRequests.delete(key);
  }

  /**
   * Get the number of pending requests
   */
  getPendingCount(): number {
    return this.pendingRequests.size;
  }
}

// Singleton instance
export const requestDeduplicator = new RequestDeduplicator();
