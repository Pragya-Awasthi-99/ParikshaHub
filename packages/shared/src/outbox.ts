import type { Logger } from 'pino';
import type { EventEnvelope } from './events/envelope';
import type { RabbitClient } from './rabbit';

export interface OutboxRecord {
  id: string;
  eventType: string;
  schemaVersion: number;
  routingKey: string;
  payload: unknown;
  priority?: number;
}

export interface OutboxStore {
  claimPending(limit: number): Promise<OutboxRecord[]>;
  markPublished(id: string): Promise<void>;
  markFailed(id: string, errorMessage: string): Promise<void>;
}

export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;
  private currentDelayMs: number;

  constructor(
    private readonly store: OutboxStore,
    private readonly rabbit: RabbitClient,
    private readonly logger: Logger,
    private readonly intervalMs = 250,
    private readonly batchSize = 200,
    private readonly idleBackoffMaxMs = 0,
  ) {
    this.currentDelayMs = intervalMs;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (this.idleBackoffMaxMs <= this.intervalMs) {
      this.timer = setInterval(() => {
        void this.flushOnce();
      }, this.intervalMs);
      return;
    }
    const tick = () => {
      if (this.stopped) return;
      void this.flushOnce()
        .then((published) => {
          this.currentDelayMs =
            published > 0
              ? this.intervalMs
              : Math.min(Math.max(this.currentDelayMs * 2, this.intervalMs), this.idleBackoffMaxMs);
        })
        .catch(() => {
          this.currentDelayMs = Math.min(
            Math.max(this.currentDelayMs * 2, this.intervalMs),
            this.idleBackoffMaxMs,
          );
        })
        .finally(() => {
          if (!this.stopped) {
            this.timer = setTimeout(tick, this.currentDelayMs);
            this.timer.unref();
          }
        });
    };
    this.timer = setTimeout(tick, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  async flushOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let publishedCount = 0;
    try {
      while (true) {
        const records = await this.store.claimPending(this.batchSize);
        if (records.length === 0) break;

        for (const rec of records) {
          try {
            await this.rabbit.publish(rec.routingKey, rec.payload as EventEnvelope, {
              priority: rec.priority,
            });
            await this.store.markPublished(rec.id);
            publishedCount += 1;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.error({ err, outboxId: rec.id }, 'Failed to publish outbox event');
            await this.store.markFailed(rec.id, message);
            return publishedCount;
          }
        }

        if (records.length < this.batchSize) break;
      }
      return publishedCount;
    } finally {
      this.running = false;
    }
  }
}
