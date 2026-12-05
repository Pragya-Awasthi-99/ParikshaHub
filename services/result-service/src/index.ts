import {
  checkRedisReady,
  createLogger,
  createRedisClient,
  EVENT_TYPES,
  InjectableClock,
  OutboxRelay,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { buildResultApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';

async function main() {
  const config = loadConfig();
  const logger = createLogger('result-service', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.ensureQueue({
    queue: QUEUES.RESULT_PROJECTION,
    routingKeys: [EVENT_TYPES.SCORING_COMPLETED, EVENT_TYPES.ANSWER_KEY_REVISED],
  });

  await rabbit.consume(QUEUES.RESULT_PROJECTION, 10, async (envelope) => {
    await prisma.processedEvent.upsert({
      where: {
        eventId_consumerName: {
          eventId: envelope.eventId,
          consumerName: 'result-projection-consumer',
        },
      },
      update: {},
      create: {
        eventId: envelope.eventId,
        consumerName: 'result-projection-consumer',
      },
    });
    logger.info({ eventId: envelope.eventId, eventType: envelope.eventType }, 'Processed result projection event (foundation stub)');
  });

  const outboxRelay = new OutboxRelay(createPrismaOutboxStore(), rabbit, logger);
  outboxRelay.start();

  const app = buildResultApp({
    logger,
    clock,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks: [
      { name: 'postgres:result_db', check: checkDbReady },
      { name: 'rabbitmq', check: () => rabbit.ping() },
      { name: 'redis', check: () => checkRedisReady(redis) },
    ],
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'result-service listening');
  });

  registerGracefulShutdown(logger, async () => {
    outboxRelay.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
