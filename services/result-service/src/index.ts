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
  resolveInternalServiceToken,
  scoringCompletedPayloadSchema,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildResultApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpEvaluationExporter, ResultProjectionService } from './result-service';

async function main() {
  const config = loadConfig();
  const logger = createLogger('result-service', config.LOG_LEVEL);
  warnIfInsecureProductionConfig(config, logger);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();

  const internalServiceToken = resolveInternalServiceToken({
    internalServiceToken: config.INTERNAL_SERVICE_TOKEN,
    testControlToken: config.TEST_CONTROL_TOKEN,
    jwtSecret: config.AUTH_JWT_SECRET,
  });

  const resultService = new ResultProjectionService(
    prisma,
    clock,
    logger,
    new HttpEvaluationExporter(config.EVALUATION_URL, internalServiceToken),
    {
      get: (k) => redis.get(k),
      set: (k, v, opt) => (opt?.EX ? redis.set(k, v, 'EX', opt.EX) : redis.set(k, v)),
      del: (k) => redis.del(k),
    },
  );

  await rabbit.ensureQueue({
    queue: QUEUES.RESULT_PROJECTION,
    routingKeys: [EVENT_TYPES.SCORING_COMPLETED, EVENT_TYPES.ANSWER_KEY_REVISED],
  });

  await rabbit.consume(QUEUES.RESULT_PROJECTION, 10, async (envelope) => {
    if (envelope.eventType === EVENT_TYPES.SCORING_COMPLETED) {
      const payload = scoringCompletedPayloadSchema.parse(envelope.payload);
      await resultService.handleScoringCompletedEvent({
        eventId: envelope.eventId,
        payload,
      });
      return;
    }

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
  });

  const outboxRelay = new OutboxRelay(createPrismaOutboxStore(), rabbit, logger);
  outboxRelay.start();

  const dueSweepTimer = setInterval(() => {
    void resultService.publishDueScheduledRuns('scheduled-sweep').catch((err) => {
      logger.warn({ err }, 'Scheduled publication sweep error');
    });
  }, 2000);

  const app = buildResultApp({
    logger,
    clock,
    resultService,
    jwtSecret: config.AUTH_JWT_SECRET,
    internalServiceToken,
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
    clearInterval(dueSweepTimer);
    outboxRelay.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
