import {
  answerKeyRevisedPayloadSchema,
  checkRedisReady,
  checkS3BucketReady,
  type Clock,
  ensureS3BucketExists,
  EVENT_TYPES,
  getS3ObjectBuffer,
  type Logger,
  objectionPaidPayloadSchema,
  objectionRefundedPayloadSchema,
  OutboxRelay,
  putS3Object,
  QUEUES,
  type RabbitClient,
  type ReadinessCheck,
  type RedisClient,
  resolveInternalServiceToken,
  type S3Client,
  sheetIngestedPayloadSchema,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildEvaluationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpRollResolver, SheetIngestionService } from './ingestion-service';
import { ObjectionService } from './objection-service';
import { ScoringAndNormalisationService } from './scoring-service';

export type EvaluationConfig = ReturnType<typeof loadConfig>;

export async function createEvaluationRuntime(deps: {
  config: EvaluationConfig;
  logger: Logger;
  redis: RedisClient;
  rabbit: RabbitClient;
  s3: S3Client;
  clock: Clock;
  startRelay?: boolean;
}) {
  const { config, logger, redis, rabbit, s3, clock } = deps;
  warnIfInsecureProductionConfig(config, logger);

  await ensureS3BucketExists(s3, config.S3_BUCKET_SHEETS);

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

  const rollResolver = new HttpRollResolver(config.EXAMINATION_URL);
  const ingestionService = new SheetIngestionService(
    prisma,
    clock,
    logger,
    {
      putSheet: (key, body, contentType) =>
        putS3Object(s3, { bucket: config.S3_BUCKET_SHEETS, key, body, contentType }),
      getSheet: (key) => getS3ObjectBuffer(s3, { bucket: config.S3_BUCKET_SHEETS, key }),
    },
    rollResolver,
    config.S3_BUCKET_SHEETS,
  );

  const scoringService = new ScoringAndNormalisationService(prisma, clock, logger, {
    chunkSize: config.SCORING_CHUNK_SIZE,
    chunkDelayMs: config.SCORING_CHUNK_DELAY_MS,
  });
  const objectionService = new ObjectionService(prisma, clock, logger);

  const internalServiceToken = resolveInternalServiceToken({
    internalServiceToken: config.INTERNAL_SERVICE_TOKEN,
    testControlToken: config.TEST_CONTROL_TOKEN,
    jwtSecret: config.AUTH_JWT_SECRET,
  });

  const readinessChecks: ReadinessCheck[] = [
    { name: 'postgres:eval_db', check: checkDbReady },
    { name: 'rabbitmq', check: () => rabbit.ping() },
    { name: 'redis', check: () => checkRedisReady(redis) },
    {
      name: `s3:${config.S3_BUCKET_SHEETS}`,
      check: () => checkS3BucketReady(s3, config.S3_BUCKET_SHEETS),
    },
  ];

  const app = buildEvaluationApp({
    logger,
    clock: clock as never,
    rollResolver,
    ingestionService,
    scoringService,
    objectionService,
    jwtSecret: config.AUTH_JWT_SECRET,
    internalServiceToken,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks,
  });

  async function startWorkers() {
    await rabbit.ensureQueue({
      queue: QUEUES.EVAL_SHEET_INGESTION,
      routingKeys: [EVENT_TYPES.SHEET_INGESTED, EVENT_TYPES.ATTENDANCE_RECORDED],
    });

    await rabbit.ensureQueue({
      queue: QUEUES.EVAL_SCORING,
      routingKeys: [EVENT_TYPES.ANSWER_KEY_REVISED],
    });

    await rabbit.ensureQueue({
      queue: QUEUES.EVAL_OBJECTIONS,
      routingKeys: [EVENT_TYPES.OBJECTION_PAID, EVENT_TYPES.OBJECTION_REFUNDED],
    });

    await scoringService.resumeIncompleteScoringJobs('worker-startup-recovery');

    await rabbit.consume(
      QUEUES.EVAL_SHEET_INGESTION,
      config.WORKER_PREFETCH,
      async (envelope) => {
        if (envelope.eventType === EVENT_TYPES.SHEET_INGESTED) {
          const payload = sheetIngestedPayloadSchema.parse(envelope.payload);
          const res = await ingestionService.processIngestedSheetEvent({
            eventId: envelope.eventId,
            payload,
          });
          logger.info(
            {
              eventId: envelope.eventId,
              rollNumber: payload.rollNumber,
              outcome: res.outcome,
            },
            'Processed sheet ingestion event',
          );
          return;
        }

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
      },
      { maxRetries: 2 },
    );

    await rabbit.consume(QUEUES.EVAL_SCORING, config.WORKER_PREFETCH, async (envelope) => {
      if (envelope.eventType === EVENT_TYPES.ANSWER_KEY_REVISED) {
        const payload = answerKeyRevisedPayloadSchema.parse(envelope.payload);
        const result = await scoringService.processScoringEvent({
          eventId: envelope.eventId,
          correlationId: envelope.correlationId,
          payload,
        });
        logger.info(
          {
            eventId: envelope.eventId,
            scope: payload.scope,
            shiftCode: payload.shiftCode,
            keyVersion: payload.keyVersion,
            outcome: result.outcome,
            autoNormalisedVersion: 'autoNormalisedVersion' in result ? result.autoNormalisedVersion : null,
          },
          'Processed scoring job event',
        );
        return;
      }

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
    });

    await rabbit.consume(QUEUES.EVAL_OBJECTIONS, config.WORKER_PREFETCH, async (envelope) => {
      if (envelope.eventType === EVENT_TYPES.OBJECTION_PAID) {
        const payload = objectionPaidPayloadSchema.parse(envelope.payload);
        await objectionService.markObjectionPaid({
          eventId: envelope.eventId,
          payload,
        });
        return;
      }
      if (envelope.eventType === EVENT_TYPES.OBJECTION_REFUNDED) {
        const payload = objectionRefundedPayloadSchema.parse(envelope.payload);
        await objectionService.markObjectionRefunded({
          eventId: envelope.eventId,
          payload,
        });
      }
    });
  }

  async function stop() {
    outboxRelay.stop();
    await prisma.$disconnect();
  }

  return {
    app,
    ingestionService,
    scoringService,
    objectionService,
    outboxRelay,
    readinessChecks,
    startWorkers,
    stop,
  };
}
