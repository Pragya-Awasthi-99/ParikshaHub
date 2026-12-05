import {
  createLogger,
  EVENT_TYPES,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { loadConfig } from './config';
import { prisma } from './db';

async function main() {
  const config = loadConfig();
  const logger = createLogger('notification-worker', config.LOG_LEVEL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);

  await rabbit.ensureQueue({
    queue: QUEUES.NOTIFY_DISPATCH,
    routingKeys: [
      EVENT_TYPES.ADMIT_CARD_ISSUED,
      EVENT_TYPES.RESULT_PUBLISHED,
      EVENT_TYPES.RESULT_REVISED,
    ],
  });

  await rabbit.ensureQueue({
    queue: QUEUES.NOTIFY_DEPARTMENT,
    routingKeys: [EVENT_TYPES.RESULT_PUBLISHED, EVENT_TYPES.RESULT_REVISED],
  });

  await rabbit.consume(QUEUES.NOTIFY_DISPATCH, config.WORKER_PREFETCH, async (envelope) => {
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
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed candidate notification event (foundation stub)');
  });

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
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed department webhook event (foundation stub)');
  });

  logger.info(
    { prefetch: config.WORKER_PREFETCH, smsRateLimitPerSec: config.SMS_RATE_LIMIT_PER_SEC },
    'notification-worker started',
  );

  registerGracefulShutdown(logger, async () => {
    await rabbit.close();
    await prisma.$disconnect();
  });
}

void main();
