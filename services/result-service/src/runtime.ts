import {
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
  scoringCompletedPayloadSchema,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildResultApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpEvaluationExporter, ResultProjectionService } from './result-service';

export type ResultConfig = ReturnType<typeof loadConfig>;

export async function createResultRuntime(deps: {
  config: ResultConfig;
  logger: Logger;
  redis: RedisClient;
  rabbit: RabbitClient;
  clock: Clock;
  sweepIntervalMs?: number;
  startRelay?: boolean;
}) {
  const { config, logger, redis, rabbit, clock } = deps;
  warnIfInsecureProductionConfig(config, logger);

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

  let dueSweepTimer: NodeJS.Timeout | null = null;

  const readinessChecks: ReadinessCheck[] = [
    { name: 'postgres:result_db', check: checkDbReady },
    { name: 'rabbitmq', check: () => rabbit.ping() },
    { name: 'redis', check: () => checkRedisReady(redis) },
  ];

  const app = buildResultApp({
    logger,
    clock: clock as never,
    resultService,
    jwtSecret: config.AUTH_JWT_SECRET,
    internalServiceToken,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks,
  });

  async function startConsumers() {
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

    const intervalMs = Math.max(deps.sweepIntervalMs ?? 2000, 1000);
    dueSweepTimer = setInterval(() => {
      void resultService.publishDueScheduledRuns('scheduled-sweep').catch((err) => {
        logger.warn({ err }, 'Scheduled publication sweep error');
      });
    }, intervalMs);
    dueSweepTimer.unref();
  }

  async function stop() {
    if (dueSweepTimer) {
      clearInterval(dueSweepTimer);
      dueSweepTimer = null;
    }
    outboxRelay.stop();
    await prisma.$disconnect();
  }

  return {
    app,
    resultService,
    outboxRelay,
    readinessChecks,
    startConsumers,
    stop,
  };
}
