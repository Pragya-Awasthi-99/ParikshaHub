import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import type { Logger } from 'pino';
import { runWithCorrelationId } from './correlation';
import { EXCHANGES } from './events/contracts';
import { eventEnvelopeSchema, type EventEnvelope } from './events/envelope';

export interface QueueBinding {
  queue: string;
  routingKeys: string[];
  maxPriority?: number;
}

interface RegisteredConsumer {
  queue: string;
  prefetch: number;
  handler: (envelope: EventEnvelope, raw: ConsumeMessage) => Promise<void>;
  options?: { maxRetries?: number };
}

export class RabbitClient {
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private connectPromise: Promise<Channel> | null = null;
  private closing = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private readonly bindings = new Map<string, QueueBinding>();
  private readonly consumers: RegisteredConsumer[] = [];

  constructor(
    private readonly url: string,
    private readonly logger: Logger,
  ) {}

  private scheduleReconnect(): void {
    if (this.closing || this.reconnectTimer || this.consumers.length === 0) return;
    this.reconnectAttempts += 1;
    const delayMs = Math.min(1000 * 2 ** Math.min(this.reconnectAttempts - 1, 4), 15_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.restoreTopologyAndConsumers().catch((err) => {
        this.logger.warn({ err, delayMs }, 'RabbitMQ background reconnect attempt failed; retrying');
        this.scheduleReconnect();
      });
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private async restoreTopologyAndConsumers(): Promise<void> {
    if (this.closing) return;
    await this.connect(3, 500);
    for (const binding of this.bindings.values()) {
      await this.ensureQueue(binding);
    }
    for (const item of this.consumers) {
      await this.bindConsumer(item);
    }
    this.reconnectAttempts = 0;
    this.logger.info(
      { bindings: this.bindings.size, consumers: this.consumers.length },
      'RabbitMQ connection and consumers restored',
    );
  }

  async connect(maxAttempts = 15, initialDelayMs = 1000): Promise<Channel> {
    if (this.channel) {
      return this.channel;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = (async () => {
      let lastErr: unknown;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const conn = await amqp.connect(this.url);
          conn.on('error', (err) => {
            this.logger.error({ err }, 'RabbitMQ connection error');
          });
          conn.on('close', () => {
            this.logger.warn('RabbitMQ connection closed');
            this.connection = null;
            this.channel = null;
            this.scheduleReconnect();
          });

          const ch = await conn.createChannel();
          ch.on('error', (err) => {
            this.logger.error({ err }, 'RabbitMQ channel error');
          });
          ch.on('close', () => {
            if (this.channel === ch) {
              this.channel = null;
              this.scheduleReconnect();
            }
          });
          await ch.assertExchange(EXCHANGES.DOMAIN_EVENTS, 'topic', { durable: true });
          await ch.assertExchange(EXCHANGES.DEAD_LETTER, 'topic', { durable: true });

          this.connection = conn;
          this.channel = ch;
          this.reconnectAttempts = 0;
          return ch;
        } catch (err) {
          lastErr = err;
          if (attempt < maxAttempts) {
            const delayMs = Math.min(initialDelayMs * attempt, 5000);
            this.logger.warn({ attempt, maxAttempts, delayMs }, 'RabbitMQ not ready yet, retrying connect');
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }
      }

      throw lastErr;
    })();

    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async ensureQueue(binding: QueueBinding): Promise<void> {
    this.bindings.set(binding.queue, binding);
    const ch = await this.connect();
    const dlqName = `${binding.queue}.dlq`;

    await ch.assertQueue(dlqName, { durable: true });
    await ch.bindQueue(dlqName, EXCHANGES.DEAD_LETTER, binding.queue);

    const args: Record<string, unknown> = {
      'x-dead-letter-exchange': EXCHANGES.DEAD_LETTER,
      'x-dead-letter-routing-key': binding.queue,
    };
    if (binding.maxPriority) {
      args['x-max-priority'] = binding.maxPriority;
    }

    await ch.assertQueue(binding.queue, {
      durable: true,
      arguments: args,
    });

    for (const key of binding.routingKeys) {
      await ch.bindQueue(binding.queue, EXCHANGES.DOMAIN_EVENTS, key);
    }
  }

  async publish(
    routingKey: string,
    envelope: EventEnvelope,
    options?: { priority?: number },
  ): Promise<void> {
    const payload = Buffer.from(JSON.stringify(envelope), 'utf8');
    const props = {
      persistent: true,
      contentType: 'application/json',
      messageId: envelope.eventId,
      correlationId: envelope.correlationId,
      priority: options?.priority,
      headers: {
        schemaVersion: envelope.schemaVersion,
        eventType: envelope.eventType,
        producer: envelope.producer,
      },
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ch = await this.connect();
      try {
        const published = ch.publish(EXCHANGES.DOMAIN_EVENTS, routingKey, payload, props);
        if (!published) {
          await new Promise<void>((resolve) => ch.once('drain', resolve));
        }
        return;
      } catch (err) {
        if (attempt === 1) throw err;
        this.channel = null;
      }
    }
  }

  private async bindConsumer(item: RegisteredConsumer): Promise<string> {
    const ch = await this.connect();
    await ch.prefetch(item.prefetch);
    const maxRetries = Math.max(item.options?.maxRetries ?? 0, 0);

    const { consumerTag } = await ch.consume(item.queue, async (msg) => {
      if (!msg) return;

      let parsedEnvelope: EventEnvelope;
      try {
        const rawJson = JSON.parse(msg.content.toString('utf8'));
        parsedEnvelope = eventEnvelopeSchema.parse(rawJson);
      } catch (err) {
        this.logger.error({ err, queue: item.queue }, 'Malformed event payload routed to DLQ');
        ch.nack(msg, false, false);
        return;
      }

      const headers = (msg.properties.headers ?? {}) as Record<string, unknown>;
      const retryCount = Number(headers['x-retry-count'] ?? 0) || 0;

      await runWithCorrelationId(parsedEnvelope.correlationId, async () => {
        try {
          await item.handler(parsedEnvelope, msg);
          ch.ack(msg);
        } catch (err) {
          const isPermanent =
            typeof err === 'object' &&
            err !== null &&
            'permanent' in err &&
            Boolean((err as { permanent?: unknown }).permanent);
          const errMsg = err instanceof Error ? err.message : String(err);

          if (!isPermanent && retryCount < maxRetries) {
            const nextAttempt = retryCount + 1;
            this.logger.warn(
              {
                queue: item.queue,
                eventId: parsedEnvelope.eventId,
                attempt: nextAttempt,
                maxRetries,
                errMsg,
              },
              'Transient consumer failure; requeuing with bounded retry count',
            );
            ch.sendToQueue(item.queue, msg.content, {
              ...msg.properties,
              persistent: true,
              headers: {
                ...headers,
                'x-retry-count': nextAttempt,
                'x-last-error': errMsg.slice(0, 250),
              },
            });
            ch.ack(msg);
            return;
          }

          this.logger.error(
            {
              err,
              queue: item.queue,
              eventId: parsedEnvelope.eventId,
              eventType: parsedEnvelope.eventType,
              retryCount,
              isPermanent,
            },
            'Message processing failed; nacking to DLX',
          );
          ch.nack(msg, false, false);
        }
      });
    });

    return consumerTag;
  }

  async consume(
    queue: string,
    prefetch: number,
    handler: (envelope: EventEnvelope, raw: ConsumeMessage) => Promise<void>,
    options?: { maxRetries?: number },
  ): Promise<string> {
    const registration: RegisteredConsumer = { queue, prefetch, handler, options };
    this.consumers.push(registration);
    return this.bindConsumer(registration);
  }

  async ping(): Promise<boolean> {
    try {
      await this.connect();
      return Boolean(this.channel);
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      await this.channel?.close();
    } catch {
      // ignore close errors during shutdown
    }
    try {
      await this.connection?.close();
    } catch {
      // ignore close errors during shutdown
    }
    this.channel = null;
    this.connection = null;
  }
}
