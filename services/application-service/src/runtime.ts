import {
  checkRedisReady,
  checkS3BucketReady,
  type Clock,
  ensureS3BucketExists,
  EVENT_TYPES,
  getS3ObjectBuffer,
  type Logger,
  objectionUpheldPayloadSchema,
  OutboxRelay,
  putS3Object,
  QUEUES,
  type RabbitClient,
  type ReadinessCheck,
  type RedisClient,
  resolveInternalServiceToken,
  type S3Client,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildApplicationApp } from './app';
import { AuthService } from './auth-service';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';
import { HttpPaymentGatewayClient } from './gateway';
import { ApplicationPaymentService } from './payment-service';

export type ApplicationConfig = ReturnType<typeof loadConfig>;

export async function createApplicationRuntime(deps: {
  config: ApplicationConfig;
  logger: Logger;
  redis: RedisClient;
  rabbit: RabbitClient;
  s3: S3Client;
  clock: Clock;
  startRelay?: boolean;
}) {
  const { config, logger, redis, rabbit, s3, clock } = deps;
  warnIfInsecureProductionConfig(config, logger);

  await ensureS3BucketExists(s3, config.S3_BUCKET_PHOTOS);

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

  const readinessChecks: ReadinessCheck[] = [
    { name: 'postgres:app_db', check: checkDbReady },
    { name: 'rabbitmq', check: () => rabbit.ping() },
    { name: 'redis', check: () => checkRedisReady(redis) },
    {
      name: `s3:${config.S3_BUCKET_PHOTOS}`,
      check: () => checkS3BucketReady(s3, config.S3_BUCKET_PHOTOS),
    },
  ];

  const app = buildApplicationApp({
    logger,
    clock: clock as never,
    paymentService,
    authService,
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
  }

  async function stop() {
    outboxRelay.stop();
    await prisma.$disconnect();
  }

  return {
    app,
    authService,
    paymentService,
    outboxRelay,
    readinessChecks,
    startConsumers,
    stop,
  };
}
