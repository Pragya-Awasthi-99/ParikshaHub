import {
  checkRedisReady,
  createLogger,
  createRedisClient,
  InjectableClock,
  OutboxRelay,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { buildNotificationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';

async function main() {
  const config = loadConfig();
  const logger = createLogger('notification-service', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();
  const outboxRelay = new OutboxRelay(createPrismaOutboxStore(), rabbit, logger);
  outboxRelay.start();

  const app = buildNotificationApp({
    logger,
    clock,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks: [
      { name: 'postgres:notify_db', check: checkDbReady },
      { name: 'rabbitmq', check: () => rabbit.ping() },
      { name: 'redis', check: () => checkRedisReady(redis) },
    ],
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'notification-service listening');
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
