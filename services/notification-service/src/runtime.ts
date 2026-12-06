import {
  centreCancelledPayloadSchema,
  checkRedisReady,
  type Clock,
  EVENT_TYPES,
  type Logger,
  OutboxRelay,
  QUEUES,
  type RabbitClient,
  type ReadinessCheck,
  type RedisClient,
  resolveInternalServiceToken,
  resultPublishedPayloadSchema,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { z } from 'zod';
import { buildNotificationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { NotificationService } from './notification-service';

export type NotificationConfig = ReturnType<typeof loadConfig>;

const admitCardIssuedEventSchema = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid(),
  rollNumber: z.string().min(1),
  centreCode: z.string().min(1),
  shiftCode: z.string().min(1),
  cardVersion: z.number().int().positive(),
});

export async function createNotificationRuntime(deps: {
  config: NotificationConfig;
  logger: Logger;
  redis: RedisClient;
  rabbit: RabbitClient;
  clock: Clock;
  fallbackSweepIntervalMs?: number;
  startRelay?: boolean;
}) {
  const { config, logger, redis, rabbit, clock } = deps;
  warnIfInsecureProductionConfig(config, logger);

  const outboxRelay = new OutboxRelay(
    createPrismaOutboxStore(),
    rabbit,
    logger,
    config.OUTBOX_POLL_INTERVAL_MS,
    200,
    config.OUTBOX_IDLE_BACKOFF_MAX_MS,
  );
  if (deps.startRelay !== false) {
    outboxRelay.start();
  }

  const internalServiceToken = resolveInternalServiceToken({
    internalServiceToken: config.INTERNAL_SERVICE_TOKEN,
    testControlToken: config.TEST_CONTROL_TOKEN,
    jwtSecret: config.AUTH_JWT_SECRET,
  });

  const notificationService = new NotificationService(prisma, clock, logger, {
    simulatorsUrl: config.SIMULATORS_URL,
    resultUrl: config.RESULT_URL,
    applicationUrl: config.APPLICATION_URL,
    testControlToken: internalServiceToken,
    smsRateLimitPerSec: config.SMS_RATE_LIMIT_PER_SEC,
    smsReceiptWaitMs: config.SMS_RECEIPT_WAIT_MS,
  });

  let fallbackTimer: NodeJS.Timeout | null = null;

  const readinessChecks: ReadinessCheck[] = [
    { name: 'postgres:notify_db', check: checkDbReady },
    { name: 'rabbitmq', check: () => rabbit.ping() },
    { name: 'redis', check: () => checkRedisReady(redis) },
  ];

  const app = buildNotificationApp({
    logger,
    clock: clock as never,
    jwtSecret: config.AUTH_JWT_SECRET,
    notificationService,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks,
  });

  async function startWorkers() {
    await rabbit.ensureQueue({
      queue: QUEUES.NOTIFY_DISPATCH,
      routingKeys: [
        EVENT_TYPES.ADMIT_CARD_ISSUED,
        EVENT_TYPES.CENTRE_CANCELLED,
        EVENT_TYPES.RESULT_PUBLISHED,
        EVENT_TYPES.RESULT_REVISED,
      ],
    });

    await rabbit.ensureQueue({
      queue: QUEUES.NOTIFY_DEPARTMENT,
      routingKeys: [EVENT_TYPES.RESULT_PUBLISHED, EVENT_TYPES.RESULT_REVISED],
    });

    await rabbit.consume(
      QUEUES.NOTIFY_DISPATCH,
      config.WORKER_PREFETCH,
      async (envelope) => {
        if (envelope.eventType === EVENT_TYPES.CENTRE_CANCELLED) {
          const payload = centreCancelledPayloadSchema.parse(envelope.payload);
          const res = await notificationService.handleCentreCancelled({
            eventId: envelope.eventId,
            payload,
          });
          logger.info(
            {
              eventId: envelope.eventId,
              cancellationRunId: payload.cancellationRunId,
              outcome: res.outcome,
              sent: res.sent,
              skippedDuplicate: res.skippedDuplicate,
            },
            'Processed CENTRE_CANCELLED notification event',
          );
          return;
        }

        if (
          envelope.eventType === EVENT_TYPES.RESULT_PUBLISHED ||
          envelope.eventType === EVENT_TYPES.RESULT_REVISED
        ) {
          const payload = resultPublishedPayloadSchema.parse(envelope.payload);
          const res = await notificationService.handleResultPublished({
            eventId: envelope.eventId,
            eventType: envelope.eventType,
            payload,
          });
          logger.info(
            {
              eventId: envelope.eventId,
              publicationRunId: payload.publicationRunId,
              outcome: res.outcome,
              sent: res.sent,
              skippedDuplicate: res.skippedDuplicate,
            },
            'Processed result publication notification event',
          );
          return;
        }

        if (envelope.eventType === EVENT_TYPES.ADMIT_CARD_ISSUED) {
          const parsed = admitCardIssuedEventSchema.safeParse(envelope.payload);
          if (parsed.success) {
            await notificationService.handleAdmitCardIssued({
              eventId: envelope.eventId,
              payload: parsed.data,
            });
            return;
          }
        }

        await prisma.processedEvent.upsert({
          where: {
            eventId_consumerName: {
              eventId: envelope.eventId,
              consumerName: 'notification-dispatch-worker',
            },
          },
          update: {},
          create: {
            eventId: envelope.eventId,
            consumerName: 'notification-dispatch-worker',
          },
        });
      },
      { maxRetries: 5 },
    );

    await rabbit.consume(QUEUES.NOTIFY_DEPARTMENT, config.WORKER_PREFETCH, async (envelope) => {
      await prisma.processedEvent.upsert({
        where: {
          eventId_consumerName: {
            eventId: envelope.eventId,
            consumerName: 'notification-department-worker',
          },
        },
        update: {},
        create: {
          eventId: envelope.eventId,
          consumerName: 'notification-department-worker',
        },
      });
      logger.info(
        { eventId: envelope.eventId, eventType: envelope.eventType },
        'Processed department webhook event',
      );
    });

    const intervalMs = Math.max(deps.fallbackSweepIntervalMs ?? 1000, 500);
    fallbackTimer = setInterval(() => {
      void notificationService.reconcileUnconfirmedDeliveries().catch((err) => {
        logger.warn({ err }, 'Notification fallback sweep iteration error');
      });
    }, intervalMs);
    fallbackTimer.unref();
  }

  async function stop() {
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
    outboxRelay.stop();
    await prisma.$disconnect();
  }

  return {
    app,
    notificationService,
    outboxRelay,
    readinessChecks,
    startWorkers,
    stop,
  };
}
