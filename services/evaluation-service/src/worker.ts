import {
  answerKeyRevisedPayloadSchema,
  createLogger,
  createRedisClient,
  createS3Client,
  ensureS3BucketExists,
  EVENT_TYPES,
  getS3ObjectBuffer,
  InjectableClock,
  objectionPaidPayloadSchema,
  objectionRefundedPayloadSchema,
  putS3Object,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
  sheetIngestedPayloadSchema,
} from '@parikshahub/shared';
import { loadConfig } from './config';
import { prisma } from './db';
import { HttpRollResolver, SheetIngestionService } from './ingestion-service';
import { ObjectionService } from './objection-service';
import { ScoringAndNormalisationService } from './scoring-service';

async function main() {
  const config = loadConfig();
  const logger = createLogger('evaluation-worker', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const s3 = createS3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    accessKey: config.S3_ACCESS_KEY,
    secretKey: config.S3_SECRET_KEY,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
  });
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();
  await ensureS3BucketExists(s3, config.S3_BUCKET_SHEETS);

  const ingestionService = new SheetIngestionService(
    prisma,
    clock,
    logger,
    {
      putSheet: (key, body, contentType) =>
        putS3Object(s3, { bucket: config.S3_BUCKET_SHEETS, key, body, contentType }),
      getSheet: (key) => getS3ObjectBuffer(s3, { bucket: config.S3_BUCKET_SHEETS, key }),
    },
    new HttpRollResolver(config.EXAMINATION_URL),
    config.S3_BUCKET_SHEETS,
  );

  const scoringService = new ScoringAndNormalisationService(prisma, clock, logger, {
    chunkSize: config.SCORING_CHUNK_SIZE,
    chunkDelayMs: config.SCORING_CHUNK_DELAY_MS,
  });
  const objectionService = new ObjectionService(prisma, clock, logger);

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
  { maxRetries: 2 });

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
      return;
    }
  });

  logger.info({ prefetch: config.WORKER_PREFETCH }, 'evaluation-worker started');

  registerGracefulShutdown(logger, async () => {
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
