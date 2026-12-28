/**
 * Request Batcher
 * Batches multiple API requests into a single HTTP call
 * Reduces network overhead and improves performance
 */

interface BatchItem {
  endpoint: string;
  resolve: (value: any) => void;
  reject: (error: any) => void;
}

class RequestBatcher {
  private batch: BatchItem[] = [];
  private batchTimer: NodeJS.Timeout | null = null;
  private readonly BATCH_DELAY = 50; // 50ms batching window

  /**
   * Add a request to the batch
   * @param endpoint - API endpoint to call
   * @returns Promise that resolves when the batched request completes
   */
  addToBatch(endpoint: string): Promise<any> {
    return new Promise((resolve, reject) => {
      this.batch.push({ endpoint, resolve, reject });

      // Start batch timer if not already running
      if (!this.batchTimer) {
        this.batchTimer = setTimeout(() => {
          this.executeBatch();
        }, this.BATCH_DELAY);
      }
    });
  }

  /**
   * Execute the batched requests
   * @private
   */
  private async executeBatch() {
    if (this.batch.length === 0) return;

    const currentBatch = [...this.batch];
    this.batch = [];
    this.batchTimer = null;

    if (process.env.NODE_ENV === 'development') {
      console.log(`[RequestBatcher] Executing batch of ${currentBatch.length} requests`);
    }

    try {
      // Send batched request
      const response = await fetch('/api/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: currentBatch.map((item) => item.endpoint),
        }),
      });

      if (!response.ok) {
        throw new Error(`Batch request failed: ${response.statusText}`);
      }

      const results = await response.json();

      // Resolve each request with its corresponding result
      currentBatch.forEach((item, index) => {
        if (results[index] && results[index].error) {
          item.reject(new Error(results[index].error));
        } else {
          item.resolve(results[index]);
        }
      });
    } catch (error) {
      // Reject all requests in the batch if the batch request fails
      if (process.env.NODE_ENV === 'development') {
        console.error('[RequestBatcher] Batch request failed:', error);
      }
      currentBatch.forEach((item) => {
        item.reject(error);
      });
    }
  }

  /**
   * Clear the current batch (useful for cleanup or testing)
   */
  clear() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.batch = [];
  }

  /**
   * Get the current batch size
   */
  getBatchSize(): number {
    return this.batch.length;
  }
}

// Singleton instance
export const requestBatcher = new RequestBatcher();
