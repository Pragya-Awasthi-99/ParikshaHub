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

  constructor(
    private readonly store: OutboxStore,
    private readonly rabbit: RabbitClient,
    private readonly logger: Logger,
    private readonly intervalMs = 250,
    private readonly batchSize = 200,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flushOnce();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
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
