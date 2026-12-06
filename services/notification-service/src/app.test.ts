import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
import { buildNotificationApp } from './app';

describe('notification-service foundation', () => {
  it('serves /health and service info', async () => {
    const logger = createLogger('notification-service-test', 'error');
    const app = buildNotificationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('notification-service');

    const info = await request(app).get('/api/v1/notifications/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('integrated-reliable-dispatch');
  });

  it('deduplicates replayed CENTRE_CANCELLED events and falls back to WhatsApp only for unconfirmed SMS', async () => {
    const http = await import('node:http');
    const deliveries: Array<Record<string, unknown>> = [];
    const processed = new Set<string>();
    const droppedCandidate = '11111111-1111-4111-8111-111111111111';
    const confirmedCandidate = '22222222-2222-4222-8222-222222222222';
    const smsSentIds: string[] = [];
    const waSentIds: string[] = [];
    const droppedMsgs = new Set<string>();

    const simServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (req.url === '/simulators/sms/send') {
          const msgId = `SMS-${smsSentIds.length + 1}`;
          smsSentIds.push(body.candidateId);
          if (body.candidateId === droppedCandidate) droppedMsgs.add(msgId);
          res.writeHead(202, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ accepted: true, providerMessageId: msgId }));
          return;
        }
        if (req.url === '/simulators/sms/receipts/query') {
          const receipts = (body.messageIds as string[]).map((id) => ({
            providerMessageId: id,
            status: droppedMsgs.has(id) ? 'PENDING' : 'DELIVERED',
          }));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ receipts }));
          return;
        }
        if (req.url === '/simulators/whatsapp/send') {
          waSentIds.push(body.candidateId);
          res.writeHead(202, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ accepted: true, providerMessageId: `WA-${waSentIds.length}` }));
          return;
        }
        if (req.url?.startsWith('/simulators/whatsapp/status/')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'DELIVERED' }));
          return;
        }
        res.writeHead(404).end();
      });
    });

    await new Promise<void>((r) => simServer.listen(0, '127.0.0.1', r));
    try {
      const simPort = (simServer.address() as { port: number }).port;
      const { NotificationService } = await import('./notification-service');

      const fakePrisma = {
        processedEvent: {
          findUnique: async ({ where }: { where: { eventId_consumerName: { eventId: string; consumerName: string } } }) =>
            processed.has(`${where.eventId_consumerName.eventId}:${where.eventId_consumerName.consumerName}`)
              ? { eventId: where.eventId_consumerName.eventId }
              : null,
          createMany: async ({ data }: { data: Array<{ eventId: string; consumerName: string }> }) => {
            for (const row of data) processed.add(`${row.eventId}:${row.consumerName}`);
          },
        },
        notificationDelivery: {
          findMany: async ({ where }: { where: Record<string, unknown> }) =>
            deliveries.filter((d) => {
              if (where.eventType && d.eventType !== where.eventType) return false;
              if (where.referenceId && d.referenceId !== where.referenceId) return false;
              if (where.channel && d.channel !== where.channel) return false;
              if (where.status && d.status !== where.status) return false;
              return true;
            }),
          findUnique: async ({
            where,
          }: {
            where: {
              candidateId_eventType_referenceId_channel: {
                candidateId: string;
                eventType: string;
                referenceId: string;
                channel: string;
              };
            };
          }) => {
            const k = where.candidateId_eventType_referenceId_channel;
            return (
              deliveries.find(
                (d) =>
                  d.candidateId === k.candidateId &&
                  d.eventType === k.eventType &&
                  d.referenceId === k.referenceId &&
                  d.channel === k.channel,
              ) ?? null
            );
          },
          create: async ({ data }: { data: Record<string, unknown> }) => {
            const dup = deliveries.find(
              (d) =>
                d.candidateId === data.candidateId &&
                d.eventType === data.eventType &&
                d.referenceId === data.referenceId &&
                d.channel === data.channel,
            );
            if (dup) throw new Error('Unique violation');
            deliveries.push(data);
            return data;
          },
          update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const idx = deliveries.findIndex((d) => d.id === where.id);
            if (idx >= 0) deliveries[idx] = { ...deliveries[idx], ...data };
            return deliveries[idx];
          },
          updateMany: async ({
            where,
            data,
          }: {
            where: { id: string; status: string };
            data: Record<string, unknown>;
          }) => {
            const idx = deliveries.findIndex((d) => d.id === where.id && d.status === where.status);
            if (idx < 0) return { count: 0 };
            deliveries[idx] = { ...deliveries[idx], ...data };
            return { count: 1 };
          },
        },
      };

      const svc = new NotificationService(
        fakePrisma as never,
        new InjectableClock('system'),
        createLogger('notify-unit', 'error'),
        {
          simulatorsUrl: `http://127.0.0.1:${simPort}`,
          resultUrl: `http://127.0.0.1:${simPort}`,
          applicationUrl: `http://127.0.0.1:${simPort}`,
          testControlToken: 'tok-12345',
          smsRateLimitPerSec: 100,
          smsReceiptWaitMs: 50,
        },
      );

      const payload = {
        cancellationRunId: '33333333-3333-4333-8333-333333333333',
        centreId: '44444444-4444-4444-8444-444444444444',
        centreCode: 'D01-C900',
        reason: 'Power outage',
        reallocatedCount: 2,
        unallocatedCount: 0,
        cancelledAt: new Date().toISOString(),
        notifications: [
          {
            candidateId: droppedCandidate,
            applicationId: '55555555-5555-4555-8555-555555555555',
            reallocated: true,
            oldRollNumber: 'R-1',
            newRollNumber: 'R-NEW-1',
            newCentreCode: 'D01-C202',
            newShiftCode: 'SHIFT_1',
          },
          {
            candidateId: confirmedCandidate,
            applicationId: '66666666-6666-4666-8666-666666666666',
            reallocated: true,
            oldRollNumber: 'R-2',
            newRollNumber: 'R-NEW-2',
            newCentreCode: 'D01-C202',
            newShiftCode: 'SHIFT_1',
          },
        ],
      };

      await svc.handleCentreCancelled({
        eventId: '77777777-7777-4777-8777-777777777777',
        payload,
      });
      // Replay same payload under new eventId -> unique constraint + existing check must skip duplicate SMS
      const replay = await svc.handleCentreCancelled({
        eventId: '88888888-8888-4888-8888-888888888888',
        payload,
      });
      expect(replay.sent).toBe(0);
      expect(replay.skippedDuplicate).toBe(2);
      expect(smsSentIds).toHaveLength(2);

      const rec = await svc.reconcileUnconfirmedDeliveries({ forceAll: true });
      expect(rec.confirmedSms).toBe(1);
      expect(rec.triggeredWhatsapp).toBe(1);
      expect(waSentIds).toEqual([droppedCandidate]);
    } finally {
      simServer.close();
    }
  });
});
