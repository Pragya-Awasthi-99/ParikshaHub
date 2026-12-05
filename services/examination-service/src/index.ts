import {
  checkRedisReady,
  checkS3BucketReady,
  createLogger,
  createRedisClient,
  createS3Client,
  ensureS3BucketExists,
  InjectableClock,
  OutboxRelay,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { ExaminationAllocationService } from './allocation-service';
import { buildExaminationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';

async function main() {
  const config = loadConfig();
  const logger = createLogger('examination-service', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const s3 = createS3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    accessKey: config.S3_ACCESS_KEY,
    secretKey: config.S3_SECRET_KEY,
  });
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();
  await ensureS3BucketExists(s3, config.S3_BUCKET_ADMIT_CARDS);
  const outboxRelay = new OutboxRelay(createPrismaOutboxStore(), rabbit, logger);
  outboxRelay.start();

  const allocationService = new ExaminationAllocationService(prisma, clock, logger);

  const app = buildExaminationApp({
    logger,
    clock,
    allocationService,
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
