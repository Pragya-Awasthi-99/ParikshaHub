import {
  admitCardRequestedPayloadSchema,
  applicationPaymentConfirmedPayloadSchema,
  applicationPhotoUpdatedPayloadSchema,
  checkRedisReady,
  checkS3BucketReady,
  type Clock,
  ensureS3BucketExists,
  EVENT_TYPES,
  getS3ObjectBuffer,
  type Logger,
  OutboxRelay,
  PRIORITY_LEVELS,
  putS3Object,
  QUEUES,
  type RabbitClient,
  type ReadinessCheck,
  type RedisClient,
  type S3Client,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { z } from 'zod';
import { AdmitCardService } from './admit-card-service';
import { ExaminationAllocationService } from './allocation-service';
import { buildExaminationApp } from './app';
import { loadConfig } from './config';
import { checkDbReady, createPrismaOutboxStore, prisma } from './db';

export type ExaminationConfig = ReturnType<typeof loadConfig>;

const allocationRunRequestedPayloadSchema = z.object({
  allocationRunId: z.string().uuid(),
  incremental: z.boolean().optional(),
  districtCodes: z.array(z.string()).optional(),
  applicationIds: z.array(z.string().uuid()).optional(),
});

export async function createExaminationRuntime(deps: {
  config: ExaminationConfig;
  logger: Logger;
  redis: RedisClient;
  rabbit: RabbitClient;
  s3: S3Client;
  clock: Clock;
  startRelay?: boolean;
}) {
  const { config, logger, redis, rabbit, s3, clock } = deps;
  warnIfInsecureProductionConfig(config, logger);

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
  if (deps.startRelay !== false) {
    outboxRelay.start();
  }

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

  const readinessChecks: ReadinessCheck[] = [
    { name: 'postgres:exam_db', check: checkDbReady },
    { name: 'rabbitmq', check: () => rabbit.ping() },
    { name: 'redis', check: () => checkRedisReady(redis) },
    {
      name: `s3:${config.S3_BUCKET_ADMIT_CARDS}`,
      check: () => checkS3BucketReady(s3, config.S3_BUCKET_ADMIT_CARDS),
    },
  ];

  const app = buildExaminationApp({
    logger,
    clock: clock as never,
    allocationService,
    admitCardService,
    jwtSecret: config.AUTH_JWT_SECRET,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
    readinessChecks,
  });

  async function startWorkers() {
    await rabbit.ensureQueue({
      queue: QUEUES.EXAM_ALLOCATION,
      routingKeys: [
        EVENT_TYPES.APPLICATION_PAID,
        EVENT_TYPES.ALLOCATION_RUN_REQUESTED,
        EVENT_TYPES.CENTRE_CANCELLED,
      ],
    });

    await rabbit.ensureQueue({
      queue: QUEUES.EXAM_ADMIT_CARD,
      routingKeys: [
        EVENT_TYPES.ADMIT_CARD_REQUESTED,
        EVENT_TYPES.APPLICATION_PHOTO_UPDATED,
      ],
      maxPriority: PRIORITY_LEVELS.URGENT + 1,
    });

    await rabbit.consume(QUEUES.EXAM_ALLOCATION, config.WORKER_PREFETCH, async (envelope) => {
      if (envelope.eventType === EVENT_TYPES.APPLICATION_PAID) {
        const payload = applicationPaymentConfirmedPayloadSchema.parse(envelope.payload);
        const result = await prisma.$transaction(async (tx) => {
          const already = await tx.processedEvent.findUnique({
            where: {
              eventId_consumerName: {
                eventId: envelope.eventId,
                consumerName: 'examination-allocation-worker',
              },
            },
          });
          if (already) return { deduplicated: true };

          await tx.processedEvent.create({
            data: {
              eventId: envelope.eventId,
              consumerName: 'examination-allocation-worker',
            },
          });
          await allocationService.upsertEligibleApplicantFromPaymentEvent(tx, payload);
          return { deduplicated: false };
        });
        logger.info(
          {
            eventId: envelope.eventId,
            applicationId: payload.applicationId,
            deduplicated: result.deduplicated,
          },
          'Processed application.payment.confirmed into eligible_applicants',
        );
        return;
      }

      if (envelope.eventType === EVENT_TYPES.ALLOCATION_RUN_REQUESTED) {
        const payload = allocationRunRequestedPayloadSchema.parse(envelope.payload);
        const claimed = await prisma.$transaction(async (tx) => {
          const already = await tx.processedEvent.findUnique({
            where: {
              eventId_consumerName: {
                eventId: envelope.eventId,
                consumerName: 'examination-allocation-worker',
              },
            },
          });
          if (already) return false;
          await tx.processedEvent.create({
            data: {
              eventId: envelope.eventId,
              consumerName: 'examination-allocation-worker',
            },
          });
          return true;
        });
        if (!claimed) return;
        await allocationService.executeAllocationRun(
          payload.allocationRunId,
          envelope.correlationId,
          payload.incremental === true,
          {
            districtCodes: payload.districtCodes,
            applicationIds: payload.applicationIds,
          },
        );
        return;
      }

      await prisma.processedEvent.upsert({
        where: {
          eventId_consumerName: {
            eventId: envelope.eventId,
            consumerName: 'examination-allocation-worker',
          },
        },
        update: {},
        create: {
          eventId: envelope.eventId,
          consumerName: 'examination-allocation-worker',
        },
      });
    });

    await rabbit.consume(QUEUES.EXAM_ADMIT_CARD, config.WORKER_PREFETCH, async (envelope) => {
      if (envelope.eventType === EVENT_TYPES.ADMIT_CARD_REQUESTED) {
        const payload = admitCardRequestedPayloadSchema.parse(envelope.payload);
        const outcome = await admitCardService.processAdmitCardJob({
          admitCardId: payload.admitCardId,
          eventId: envelope.eventId,
          correlationId: envelope.correlationId,
          expectedPhotoKey: payload.expectedPhotoKey,
          delayMs: payload.delayMs,
        });
        logger.info(
          {
            eventId: envelope.eventId,
            admitCardId: payload.admitCardId,
            priority: payload.priority,
            outcome: outcome.outcome,
          },
          'Processed admit card generation job',
        );
        return;
      }

      if (envelope.eventType === EVENT_TYPES.APPLICATION_PHOTO_UPDATED) {
        const payload = applicationPhotoUpdatedPayloadSchema.parse(envelope.payload);
        const outcome = await admitCardService.handlePhotoUpdatedEvent({
          eventId: envelope.eventId,
          correlationId: envelope.correlationId,
          payload,
        });
        logger.info(
          { eventId: envelope.eventId, candidateId: payload.candidateId, outcome: outcome.outcome },
          'Processed photo update & priority admit card regeneration check',
        );
        return;
      }

      await prisma.processedEvent.upsert({
        where: {
          eventId_consumerName: {
            eventId: envelope.eventId,
            consumerName: 'examination-admit-card-worker',
          },
        },
        update: {},
        create: {
          eventId: envelope.eventId,
          consumerName: 'examination-admit-card-worker',
        },
      });
    });
  }

  async function stop() {
    outboxRelay.stop();
    await prisma.$disconnect();
  }

  return {
    app,
    allocationService,
    admitCardService,
    outboxRelay,
    readinessChecks,
    startWorkers,
    stop,
  };
}
