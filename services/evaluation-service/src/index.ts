import {
  checkRedisReady,
  checkS3BucketReady,
  createLogger,
  createRedisClient,
  createS3Client,
  ensureS3BucketExists,
  getS3ObjectBuffer,
  InjectableClock,
  OutboxRelay,
  putS3Object,
  RabbitClient,
  registerGracefulShutdown,
  resolveInternalServiceToken,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildEvaluationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpRollResolver, SheetIngestionService } from './ingestion-service';
import { ObjectionService } from './objection-service';
import { ScoringAndNormalisationService } from './scoring-service';

async function main() {
  const config = loadConfig();
  const logger = createLogger('evaluation-service', config.LOG_LEVEL);
  warnIfInsecureProductionConfig(config, logger);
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

  const outboxRelay = new OutboxRelay(
    createPrismaOutboxStore(),
    rabbit,
    logger,
    config.OUTBOX_POLL_INTERVAL_MS,
    200,
    config.OUTBOX_IDLE_BACKOFF_MAX_MS,
  );
  outboxRelay.start();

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

  const scoringService = new ScoringAndNormalisationService(prisma, clock, logger);
  const objectionService = new ObjectionService(prisma, clock, logger);

  const internalServiceToken = resolveInternalServiceToken({
    internalServiceToken: config.INTERNAL_SERVICE_TOKEN,
    testControlToken: config.TEST_CONTROL_TOKEN,
    jwtSecret: config.AUTH_JWT_SECRET,
  });

  const app = buildEvaluationApp({
    logger,
    clock,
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
    readinessChecks: [
      { name: 'postgres:eval_db', check: checkDbReady },
      { name: 'rabbitmq', check: () => rabbit.ping() },
      { name: 'redis', check: () => checkRedisReady(redis) },
      {
        name: `s3:${config.S3_BUCKET_SHEETS}`,
        check: () => checkS3BucketReady(s3, config.S3_BUCKET_SHEETS),
      },
    ],
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'evaluation-service listening');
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
