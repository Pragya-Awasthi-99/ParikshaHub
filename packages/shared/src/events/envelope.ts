import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export const eventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  correlationId: z.string().min(1),
  causationId: z.string().min(1).optional(),
  occurredAt: z.string().datetime(),
  producer: z.string().min(1),
  aggregateId: z.string().min(1),
  payload: z.record(z.unknown()),
});

export type EventEnvelope<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  Omit<z.infer<typeof eventEnvelopeSchema>, 'payload'> & {
    payload: TPayload;
  };

export function createEventEnvelope<TPayload extends Record<string, unknown>>(params: {
  eventType: string;
  schemaVersion?: number;
  correlationId: string;
  causationId?: string;
  occurredAt?: Date;
  producer: string;
  aggregateId: string;
  payload: TPayload;
}): EventEnvelope<TPayload> {
  return {
    eventId: randomUUID(),
    eventType: params.eventType,
    schemaVersion: params.schemaVersion ?? 1,
    correlationId: params.correlationId,
    causationId: params.causationId,
    occurredAt: (params.occurredAt ?? new Date()).toISOString(),
    producer: params.producer,
    aggregateId: params.aggregateId,
    payload: params.payload,
  };
}
