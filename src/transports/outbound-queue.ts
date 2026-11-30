/**
 * OutboundQueue — Anti-Ban serial message queue for WhatsApp.
 * Ensures messages to multiple concurrent users are spaced out naturally
 * with human-like typing delays (600ms - 1200ms) to avoid Meta spam detection algorithms.
 */
export class OutboundQueue {
  private queue: Array<{
    task: () => Promise<any>;
    resolve: (val: any) => void;
    reject: (err: any) => void;
  }> = [];

  private isProcessing = false;
  private minDelayMs: number;
  private maxDelayMs: number;
  private taskTimeoutMs: number;

  constructor(minDelayMs: number = 200, maxDelayMs: number = 400, taskTimeoutMs: number = 35_000) {
    this.minDelayMs = minDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.taskTimeoutMs = taskTimeoutMs;
  }

  /**
   * Enqueues a message send task and returns a Promise that resolves when the task finishes.
   */
  public enqueue<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.processQueue();
    });
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift();
        if (!item) break;

        let timer: NodeJS.Timeout | undefined;
        try {
          const timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`OutboundQueue task timed out after ${this.taskTimeoutMs}ms`)),
              this.taskTimeoutMs
            );
          });
          const result = await Promise.race([item.task(), timeoutPromise]);
          item.resolve(result);
        } catch (err) {
          item.reject(err);
        } finally {
          if (timer) clearTimeout(timer);
        }

        // Random jitter delay between distinct outgoing messages
        if (this.queue.length > 0) {
          const delay = Math.floor(Math.random() * (this.maxDelayMs - this.minDelayMs + 1)) + this.minDelayMs;
          await new Promise(r => setTimeout(r, delay));
        }
      }
    } finally {
      this.isProcessing = false;
      if (this.queue.length > 0) {
        void this.processQueue();
      }
    }
  }

  public get pendingCount(): number {
    return this.queue.length;
  }
}

