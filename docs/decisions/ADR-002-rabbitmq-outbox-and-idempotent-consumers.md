# ADR-002: RabbitMQ, Transactional Outbox, and Idempotent Consumers

## Status
Accepted

## Context
Services must coordinate reliably across crashes, retries, duplicate webhooks, and out-of-order events. Broker durability alone only provides at-least-once delivery, not exactly-once business semantics. Additionally, urgent single-candidate tasks (photo update admit card regeneration) must jump ahead of bulk jobs, and duplicate payment captures must be prevented rather than relying on post-hoc refunds.

## Decision
1. Use **RabbitMQ** with durable topic exchanges (`parikshahub.events`), per-queue dead-letter exchanges (`parikshahub.dlx`), `x-max-priority: 10` on admit-card queues, and `basicQos` prefetch backpressure.
2. Pair every domain database with an `outbox_events` table written in the **same ACID transaction** as domain mutations, relayed asynchronously to RabbitMQ.
3. Pair every consumer with a `processed_events(event_id, consumer_name)` inbox table and DB uniqueness constraints (e.g., single active/captured payment intent per applicant/fee) to prevent duplicate captures and ensure idempotent handling.

## Alternatives Considered
1. **Redis Streams / BullMQ**: Simpler if Redis is already present, but lacks native AMQP topic routing, dead-letter exchanges, and fine-grained priority queues, and blurs cache vs. broker responsibilities.
2. **Kafka**: Over-engineered for this queue/priority/DLQ workload and heavier in local Docker Compose.

## Trade-offs & Limitations
- Outbox polling adds minor relay latency (500ms default) in exchange for crash-safe atomicity between DB writes and published events.
- We explicitly do not claim broker-level "exactly-once delivery"; business correctness relies on idempotency + DB constraints.
