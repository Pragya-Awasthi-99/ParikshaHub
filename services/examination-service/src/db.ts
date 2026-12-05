import { PrismaClient } from '../node_modules/.prisma-client';
import type { OutboxStore } from '@parikshahub/shared';

export const prisma: PrismaClient = new PrismaClient();

export async function checkDbReady(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export function createPrismaOutboxStore(): OutboxStore {
  return {
    async claimPending(limit: number) {
      const rows = await prisma.$queryRaw<
        Array<{
          id: string;
          event_type: string;
          schema_version: number;
          routing_key: string;
          priority: number;
          payload: unknown;
        }>
      >`
        SELECT id, event_type, schema_version, routing_key, priority, payload
        FROM outbox_events
        WHERE status = 'PENDING'
        ORDER BY priority DESC, created_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `;
      return rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        schemaVersion: r.schema_version,
        routingKey: r.routing_key,
        priority: r.priority,
        payload: r.payload,
      }));
    },
    async markPublished(id: string) {
      await prisma.outboxEvent.update({
        where: { id },
        data: { status: 'PUBLISHED', publishedAt: new Date() },
      });
    },
    async markFailed(id: string, errorMessage: string) {
      await prisma.outboxEvent.update({
        where: { id },
        data: {
          attempts: { increment: 1 },
          lastError: errorMessage.slice(0, 500),
        },
      });
    },
  };
}
