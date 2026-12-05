import {
  applicationPaymentConfirmedPayloadSchema,
  createLogger,
  createRedisClient,
  EVENT_TYPES,
  InjectableClock,
  PRIORITY_LEVELS,
  QUEUES,
  RabbitClient,
  registerGracefulShutdown,
} from '@parikshahub/shared';
import { z } from 'zod';
import { ExaminationAllocationService } from './allocation-service';
import { loadConfig } from './config';
import { prisma } from './db';

const allocationRunRequestedPayloadSchema = z.object({
  allocationRunId: z.string().uuid(),
});

async function main() {
  const config = loadConfig();
  const logger = createLogger('examination-worker', config.LOG_LEVEL);
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const clock = new InjectableClock(config.CLOCK_MODE, redis);
  const allocationService = new ExaminationAllocationService(prisma, clock, logger);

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
      if (!claimed) {
        logger.info({ eventId: envelope.eventId }, 'Duplicate allocation run event skipped');
        return;
      }
      await allocationService.executeAllocationRun(
        payload.allocationRunId,
        envelope.correlationId,
      );
      return;
    }

    // Foundation fallback for future events (e.g. CENTRE_CANCELLED in Scenario 3)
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
    logger.info(
      { eventId: envelope.eventId, eventType: envelope.eventType },
      'Recorded unhandled allocation queue event',
    );
  });

  await rabbit.consume(QUEUES.EXAM_ADMIT_CARD, config.WORKER_PREFETCH, async (envelope) => {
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
    logger.info(
      { eventId: envelope.eventId, eventType: envelope.eventType },
      'Processed admit card event (foundation stub)',
    );
  });

  logger.info({ prefetch: config.WORKER_PREFETCH }, 'examination-worker started');

  registerGracefulShutdown(logger, async () => {
    await rabbit.close();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
}

void main();
