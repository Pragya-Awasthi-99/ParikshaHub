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
  const logger = createLogger('evaluation-worker', config.LOG_LEVEL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);

  await rabbit.ensureQueue({
    queue: QUEUES.EVAL_SHEET_INGESTION,
    routingKeys: [EVENT_TYPES.SHEET_INGESTED, EVENT_TYPES.ATTENDANCE_RECORDED],
  });

  await rabbit.ensureQueue({
    queue: QUEUES.EVAL_SCORING,
    routingKeys: [EVENT_TYPES.ANSWER_KEY_REVISED],
  });

  await rabbit.consume(QUEUES.EVAL_SHEET_INGESTION, config.WORKER_PREFETCH, async (envelope) => {
    await prisma.processedEvent.upsert({
      where: {
        eventId_consumerName: {
          eventId: envelope.eventId,
          consumerName: 'evaluation-ingestion-worker',
        },
      },
      update: {},
      create: {
        eventId: envelope.eventId,
        consumerName: 'evaluation-ingestion-worker',
      },
    });
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed ingestion event (foundation stub)');
  });

  await rabbit.consume(QUEUES.EVAL_SCORING, config.WORKER_PREFETCH, async (envelope) => {
    await prisma.processedEvent.upsert({
      where: {
        eventId_consumerName: {
          eventId: envelope.eventId,
          consumerName: 'evaluation-scoring-worker',
        },
      },
      update: {},
      create: {
        eventId: envelope.eventId,
        consumerName: 'evaluation-scoring-worker',
      },
    });
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed scoring event (foundation stub)');
  });

  logger.info({ prefetch: config.WORKER_PREFETCH }, 'evaluation-worker started');

  registerGracefulShutdown(logger, async () => {
    await rabbit.close();
    await prisma.$disconnect();
  });
}

void main();
