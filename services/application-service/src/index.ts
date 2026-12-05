import {
  checkRedisReady,
  createLogger,
  createRedisClient,
  InjectableClock,
  OutboxRelay,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { buildApplicationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpPaymentGatewayClient } from './gateway';
import { ApplicationPaymentService } from './payment-service';

async function main() {
  const config = loadConfig();
  const logger = createLogger('application-service', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();

  const outboxRelay = new OutboxRelay(createPrismaOutboxStore(), rabbit, logger);
  outboxRelay.start();

  const gateway = new HttpPaymentGatewayClient(
    config.SIMULATORS_URL,
    config.PAYMENT_GATEWAY_TIMEOUT_MS,
  );
  const paymentService = new ApplicationPaymentService(
    prisma,
    gateway,
    clock,
    logger,
    config.PUBLIC_BASE_URL,
  );

  const app = buildApplicationApp({
    logger,
    clock,
    paymentService,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks: [
      { name: 'postgres:app_db', check: checkDbReady },
      { name: 'rabbitmq', check: () => rabbit.ping() },
      { name: 'redis', check: () => checkRedisReady(redis) },
    ],
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'application-service listening');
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
