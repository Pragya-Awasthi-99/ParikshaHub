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
      const rows = await prisma.outboxEvent.findMany({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
      return rows.map((r) => ({
        id: r.id,
        eventType: r.eventType,
        schemaVersion: r.schemaVersion,
        routingKey: r.routingKey,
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
