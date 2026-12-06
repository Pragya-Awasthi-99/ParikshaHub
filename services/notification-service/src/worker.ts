import {
  centreCancelledPayloadSchema,
  createLogger,
  createRedisClient,
  EVENT_TYPES,
  InjectableClock,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
  resolveInternalServiceToken,
  resultPublishedPayloadSchema,
} from '@parikshahub/shared';
import { z } from 'zod';
import { loadConfig } from './config';

const admitCardIssuedEventSchema = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid(),
  rollNumber: z.string().min(1),
  centreCode: z.string().min(1),
  shiftCode: z.string().min(1),
  cardVersion: z.number().int().positive(),
});
import { prisma } from './db';
import { NotificationService } from './notification-service';

async function main() {
  const config = loadConfig();
  const logger = createLogger('notification-worker', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();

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

  const fallbackTimer = setInterval(() => {
    void notificationService.reconcileUnconfirmedDeliveries().catch((err) => {
      logger.warn({ err }, 'Notification fallback sweep iteration error');
    });
  }, 1000);

  logger.info(
    {
      prefetch: config.WORKER_PREFETCH,
      smsRateLimitPerSec: config.SMS_RATE_LIMIT_PER_SEC,
      smsReceiptWaitMs: config.SMS_RECEIPT_WAIT_MS,
    },
    'notification-worker started',
  );

  registerGracefulShutdown(logger, async () => {
    clearInterval(fallbackTimer);
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
