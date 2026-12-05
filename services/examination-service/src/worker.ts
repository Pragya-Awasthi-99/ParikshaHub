import {
  createLogger,
  EVENT_TYPES,
  PRIORITY_LEVELS,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { loadConfig } from './config';
import { prisma } from './db';

async function main() {
  const config = loadConfig();
  const logger = createLogger('examination-worker', config.LOG_LEVEL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);

  await rabbit.ensureQueue({
    queue: QUEUES.EXAM_ALLOCATION,
    routingKeys: [EVENT_TYPES.APPLICATION_PAID, EVENT_TYPES.CENTRE_CANCELLED],
  });

  await rabbit.ensureQueue({
    queue: QUEUES.EXAM_ADMIT_CARD,
    routingKeys: [
      EVENT_TYPES.ADMIT_CARD_REQUESTED,
      EVENT_TYPES.APPLICATION_PHOTO_UPDATED,
    ],
    maxPriority: PRIORITY_LEVELS.URGENT + 1,
  });

  await rabbit.consume(QUEUES.EXAM_ALLOCATION, config.WORKER_PREFETCH, async (envelope) => {
    await prisma.processedEvent.upsert({
      where: {
        eventId_consumerName: {
          eventId: envelope.eventId,
          consumerName: 'examination-allocation-worker',
        },
      },
      update: {},
      create: {
        eventId: envelope.eventId,
        consumerName: 'examination-allocation-worker',
      },
    });
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed allocation event (foundation stub)');
  });

  await rabbit.consume(QUEUES.EXAM_ADMIT_CARD, config.WORKER_PREFETCH, async (envelope) => {
    await prisma.processedEvent.upsert({
      where: {
        eventId_consumerName: {
          eventId: envelope.eventId,
          consumerName: 'examination-admit-card-worker',
        },
      },
      update: {},
      create: {
        eventId: envelope.eventId,
        consumerName: 'examination-admit-card-worker',
      },
    });
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed admit card event (foundation stub)');
  });

  logger.info({ prefetch: config.WORKER_PREFETCH }, 'examination-worker started');

  registerGracefulShutdown(logger, async () => {
    await rabbit.close();
    await prisma.$disconnect();
  });
}

void main();
