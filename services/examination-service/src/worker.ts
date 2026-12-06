import {
  admitCardRequestedPayloadSchema,
  applicationPaymentConfirmedPayloadSchema,
  applicationPhotoUpdatedPayloadSchema,
  createLogger,
  createRedisClient,
  createS3Client,
  ensureS3BucketExists,
  EVENT_TYPES,
  getS3ObjectBuffer,
  InjectableClock,
  OutboxRelay,
  PRIORITY_LEVELS,
  putS3Object,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { z } from 'zod';
import { AdmitCardService } from './admit-card-service';
import { ExaminationAllocationService } from './allocation-service';
import { loadConfig } from './config';
import { createPrismaOutboxStore, prisma } from './db';

const allocationRunRequestedPayloadSchema = z.object({
  allocationRunId: z.string().uuid(),
  incremental: z.boolean().optional(),
  districtCodes: z.array(z.string()).optional(),
  applicationIds: z.array(z.string().uuid()).optional(),
});

async function main() {
  const config = loadConfig();
  const logger = createLogger('examination-worker', config.LOG_LEVEL);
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
  await ensureS3BucketExists(s3, config.S3_BUCKET_PHOTOS);

  const outboxRelay = new OutboxRelay(createPrismaOutboxStore(), rabbit, logger);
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
      });
      logger.info(
        {
          eventId: envelope.eventId,
          admitCardId: payload.admitCardId,
          outcome: outcome.outcome,
        },
        'Processed admit card generation job',
      );
      return;
    }

    if (envelope.eventType === EVENT_TYPES.APPLICATION_PHOTO_UPDATED) {
      const payload = applicationPhotoUpdatedPayloadSchema.parse(envelope.payload);
      await prisma.$transaction(async (tx) => {
        const already = await tx.processedEvent.findUnique({
          where: {
            eventId_consumerName: {
              eventId: envelope.eventId,
              consumerName: 'examination-admit-card-worker',
            },
          },
        });
        if (already) return;
        await tx.processedEvent.create({
          data: {
            eventId: envelope.eventId,
            consumerName: 'examination-admit-card-worker',
          },
        });
        await allocationService.updateCandidatePhotoKey(
          tx,
          payload.candidateId,
          payload.photoKey,
        );
      });
      logger.info(
        { eventId: envelope.eventId, candidateId: payload.candidateId },
        'Synchronized updated candidate photoKey to exam_db',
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

  logger.info({ prefetch: config.WORKER_PREFETCH }, 'examination-worker started');

  registerGracefulShutdown(logger, async () => {
    outboxRelay.stop();
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
