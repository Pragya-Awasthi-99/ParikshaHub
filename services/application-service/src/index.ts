import {
  checkRedisReady,
  checkS3BucketReady,
  createLogger,
  createRedisClient,
  createS3Client,
  ensureS3BucketExists,
  EVENT_TYPES,
  getS3ObjectBuffer,
  InjectableClock,
  objectionUpheldPayloadSchema,
  OutboxRelay,
  putS3Object,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
  resolveInternalServiceToken,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildApplicationApp } from './app';
import { AuthService } from './auth-service';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpPaymentGatewayClient } from './gateway';
import { ApplicationPaymentService } from './payment-service';

async function main() {
  const config = loadConfig();
  const logger = createLogger('application-service', config.LOG_LEVEL);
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
    {
      putPhoto: (key, body, contentType) =>
        putS3Object(s3, { bucket: config.S3_BUCKET_PHOTOS, key, body, contentType }),
      getPhoto: (key) => getS3ObjectBuffer(s3, { bucket: config.S3_BUCKET_PHOTOS, key }),
    },
  );

  const authService = new AuthService(prisma, logger, config.AUTH_JWT_SECRET);
  if (config.SEED_DEMO_ACCOUNTS) {
    await authService.ensureSyntheticDemoAccounts();
  }

  const internalServiceToken = resolveInternalServiceToken({
    internalServiceToken: config.INTERNAL_SERVICE_TOKEN,
    testControlToken: config.TEST_CONTROL_TOKEN,
    jwtSecret: config.AUTH_JWT_SECRET,
  });

  const app = buildApplicationApp({
    logger,
    clock,
    paymentService,
    authService,
    jwtSecret: config.AUTH_JWT_SECRET,
    internalServiceToken,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks: [
      { name: 'postgres:app_db', check: checkDbReady },
      { name: 'rabbitmq', check: () => rabbit.ping() },
      { name: 'redis', check: () => checkRedisReady(redis) },
      {
        name: `s3:${config.S3_BUCKET_PHOTOS}`,
        check: () => checkS3BucketReady(s3, config.S3_BUCKET_PHOTOS),
      },
    ],
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'application-service listening');
  });

  await rabbit.ensureQueue({
    queue: QUEUES.APP_OBJECTION_REFUND,
    routingKeys: [EVENT_TYPES.OBJECTION_UPHELD],
  });

  await rabbit.consume(
    QUEUES.APP_OBJECTION_REFUND,
    5,
    async (envelope) => {
      if (envelope.eventType === EVENT_TYPES.OBJECTION_UPHELD) {
        const payload = objectionUpheldPayloadSchema.parse(envelope.payload);
        const outcome = await paymentService.processObjectionUpheldRefund({
          eventId: envelope.eventId,
          correlationId: envelope.correlationId,
          payload,
        });
        logger.info(
          {
            eventId: envelope.eventId,
            objectionId: payload.objectionId,
            outcome: outcome.outcome,
          },
          'Processed objection upheld refund event',
        );
      }
    },
    { maxRetries: 4 },
  );

  registerGracefulShutdown(logger, async () => {
    outboxRelay.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
