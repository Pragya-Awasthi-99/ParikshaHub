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
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { AdmitCardService } from './admit-card-service';
import { ExaminationAllocationService } from './allocation-service';
import { buildExaminationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';

async function main() {
  const config = loadConfig();
  const logger = createLogger('examination-service', config.LOG_LEVEL);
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
  await ensureS3BucketExists(s3, config.S3_BUCKET_ADMIT_CARDS);
  await ensureS3BucketExists(s3, config.S3_BUCKET_PHOTOS);

  const outboxRelay = new OutboxRelay(
    createPrismaOutboxStore(),
    rabbit,
    logger,
    config.OUTBOX_POLL_INTERVAL_MS,
    200,
    config.OUTBOX_IDLE_BACKOFF_MAX_MS,
  );
  outboxRelay.start();

  const allocationService = new ExaminationAllocationService(prisma, clock, logger);
  const admitCardService = new AdmitCardService(
    prisma,
    clock,
    logger,
    {
      putPdf: (key, body) =>
        putS3Object(s3, {
          bucket: config.S3_BUCKET_ADMIT_CARDS,
          key,
          body,
          contentType: 'application/pdf',
        }),
      getPdf: (key) => getS3ObjectBuffer(s3, { bucket: config.S3_BUCKET_ADMIT_CARDS, key }),
      getPhoto: (key) => getS3ObjectBuffer(s3, { bucket: config.S3_BUCKET_PHOTOS, key }),
    },
    config.PUBLIC_VERIFY_BASE_URL,
    config.ADMIT_CARD_PROCESSING_DELAY_MS,
  );

  const app = buildExaminationApp({
    logger,
    clock,
    allocationService,
    admitCardService,
    jwtSecret: config.AUTH_JWT_SECRET,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks: [
      { name: 'postgres:exam_db', check: checkDbReady },
      { name: 'rabbitmq', check: () => rabbit.ping() },
      { name: 'redis', check: () => checkRedisReady(redis) },
      {
        name: `s3:${config.S3_BUCKET_ADMIT_CARDS}`,
        check: () => checkS3BucketReady(s3, config.S3_BUCKET_ADMIT_CARDS),
      },
    ],
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'examination-service listening');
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
