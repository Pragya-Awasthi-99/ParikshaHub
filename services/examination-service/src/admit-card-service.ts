import { createHash, randomUUID } from 'node:crypto';
import {
  type ApplicationPhotoUpdatedPayload,
  type Clock,
  createEventEnvelope,
  EVENT_TYPES,
  type Logger,
  PRIORITY_LEVELS,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';
import { generateAdmitCardPdf } from './admit-card-pdf';
import { ExamDomainError } from './allocation-service';

export interface AdmitCardObjectStore {
  putPdf(key: string, body: Buffer): Promise<void>;
  getPdf(key: string): Promise<Buffer>;
  getPhoto(key: string): Promise<Buffer>;
}

export class AdmitCardService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly objectStore: AdmitCardObjectStore,
    private readonly publicVerifyBaseUrl: string,
    private readonly processingDelayMs = 0,
  ) {}

  async startBatchGeneration(
    correlationId: string,
    allocationRunId?: string,
    districtCode?: string,
    delayMs?: number,
  ) {
    const now = await this.clock.now();
    const cleanDistrict = districtCode?.trim().toUpperCase();

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(20260401)`;

        const pendingAllocations = cleanDistrict
          ? await tx.$queryRaw<
              Array<{
                application_id: string;
                candidate_id: string;
                roll_number: string;
                centre_code: string;
                shift_code: string;
                seat_number: number;
                max_version: number | null;
              }>
            >`
              SELECT
                sa.application_id,
                sa.candidate_id,
                sa.roll_number,
                ec.code AS centre_code,
                cs.shift_code AS shift_code,
                sa.seat_number AS seat_number,
                (
                  SELECT MAX(ac_prev.card_version)
                  FROM admit_cards ac_prev
                  WHERE ac_prev.application_id = sa.application_id
                ) AS max_version
              FROM seat_allocations sa
              JOIN centre_shifts cs ON cs.id = sa.centre_shift_id
              JOIN exam_centres ec ON ec.id = cs.centre_id
              WHERE sa.status = 'ACTIVE'
                AND ec.district_code = ${cleanDistrict}
                AND NOT EXISTS (
                  SELECT 1 FROM admit_cards ac_active
                  WHERE ac_active.application_id = sa.application_id
                    AND ac_active.status IN ('PENDING', 'ISSUED')
                )
              ORDER BY sa.roll_number ASC
            `
          : await tx.$queryRaw<
              Array<{
                application_id: string;
                candidate_id: string;
                roll_number: string;
                centre_code: string;
                shift_code: string;
                seat_number: number;
                max_version: number | null;
              }>
            >`
              SELECT
                sa.application_id,
                sa.candidate_id,
                sa.roll_number,
                ec.code AS centre_code,
                cs.shift_code AS shift_code,
                sa.seat_number AS seat_number,
                (
                  SELECT MAX(ac_prev.card_version)
                  FROM admit_cards ac_prev
                  WHERE ac_prev.application_id = sa.application_id
                ) AS max_version
              FROM seat_allocations sa
              JOIN centre_shifts cs ON cs.id = sa.centre_shift_id
              JOIN exam_centres ec ON ec.id = cs.centre_id
              WHERE sa.status = 'ACTIVE'
                AND NOT EXISTS (
                  SELECT 1 FROM admit_cards ac_active
                  WHERE ac_active.application_id = sa.application_id
                    AND ac_active.status IN ('PENDING', 'ISSUED')
                )
              ORDER BY sa.roll_number ASC
            `;

        if (pendingAllocations.length === 0) {
          const activeAllocCount = await tx.seatAllocation.count({
            where: { status: 'ACTIVE' },
          });
          if (activeAllocCount === 0) {
            return {
              batchRun: null,
              queuedCount: 0,
              noAllocations: true,
              message: 'No active seat allocations exist yet. Run seat allocation first.',
            };
          }
          const latestBatch = await tx.admitCardBatchRun.findFirst({
            orderBy: { createdAt: 'desc' },
          });
          return {
            batchRun: latestBatch,
            queuedCount: 0,
            noAllocations: false,
            message: 'All active seat allocations already have pending or issued admit cards.',
          };
        }

        const batchRun = await tx.admitCardBatchRun.create({
          data: {
            allocationRunId: allocationRunId ?? null,
            status: 'PROCESSING',
            totalCards: pendingAllocations.length,
            startedAt: now,
          },
        });

        const cardRows: Prisma.AdmitCardCreateManyInput[] = [];
        const outboxRows: Prisma.OutboxEventCreateManyInput[] = [];

        for (const alloc of pendingAllocations) {
          const admitCardId = randomUUID();
          const cardVersion = (alloc.max_version ?? 0) + 1;
          const qrToken = randomUUID();

          cardRows.push({
            id: admitCardId,
            batchRunId: batchRun.id,
            applicationId: alloc.application_id,
            candidateId: alloc.candidate_id,
            rollNumber: alloc.roll_number,
            centreCode: alloc.centre_code,
            shiftCode: alloc.shift_code,
            seatNumber: alloc.seat_number,
            cardVersion,
            qrToken,
            status: 'PENDING',
            priority: PRIORITY_LEVELS.BULK,
          });

          const envelope = createEventEnvelope({
            eventType: EVENT_TYPES.ADMIT_CARD_REQUESTED,
            schemaVersion: 1,
            correlationId,
            occurredAt: now,
            producer: 'examination-service',
            aggregateId: admitCardId,
            payload: {
              admitCardId,
              batchRunId: batchRun.id,
              applicationId: alloc.application_id,
              cardVersion,
              priority: PRIORITY_LEVELS.BULK,
              ...(delayMs !== undefined && delayMs > 0 ? { delayMs } : {}),
            },
          });

          outboxRows.push({
            id: envelope.eventId,
            aggregateId: admitCardId,
            eventType: envelope.eventType,
            schemaVersion: envelope.schemaVersion,
            routingKey: EVENT_TYPES.ADMIT_CARD_REQUESTED,
            priority: PRIORITY_LEVELS.BULK,
            payload: envelope as unknown as Prisma.InputJsonValue,
            status: 'PENDING',
          });
        }

        const chunkSize = 5000;
        for (let i = 0; i < cardRows.length; i += chunkSize) {
          await tx.admitCard.createMany({ data: cardRows.slice(i, i + chunkSize) });
          await tx.outboxEvent.createMany({ data: outboxRows.slice(i, i + chunkSize) });
        }

        return {
          batchRun,
          queuedCount: cardRows.length,
        };
      },
      { timeout: 60_000 },
    );
  }

  async generateTargetedCards(
    input: { applicationIds: string[]; regenerateIfIssued?: boolean },
    correlationId: string,
  ) {
    const uniqueAppIds = [...new Set(input.applicationIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueAppIds.length === 0) {
      throw new ExamDomainError(400, 'At least one applicationId is required');
    }
    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(20260401)`;

      const allocations = await tx.seatAllocation.findMany({
        where: {
          applicationId: { in: uniqueAppIds },
          status: 'ACTIVE',
        },
        include: {
          centreShift: { include: { centre: true } },
        },
        orderBy: { rollNumber: 'asc' },
      });

      const foundIds = new Set(allocations.map((a) => a.applicationId));
      const unallocatedApplicationIds = uniqueAppIds.filter((id) => !foundIds.has(id));
      if (allocations.length === 0) {
        return {
          batchRun: null,
          targetedCount: uniqueAppIds.length,
          queuedCount: 0,
          skippedAlreadyIssuedCount: 0,
          unallocatedApplicationIds,
          message: 'None of the selected records currently have an ACTIVE seat allocation.',
        };
      }

      const existingCards = await tx.admitCard.findMany({
        where: { applicationId: { in: allocations.map((a) => a.applicationId) } },
        orderBy: { cardVersion: 'desc' },
      });
      const existingByApp = new Map<string, typeof existingCards>();
      for (const c of existingCards) {
        const list = existingByApp.get(c.applicationId) ?? [];
        list.push(c);
        existingByApp.set(c.applicationId, list);
      }

      const toGenerate: Array<{
        allocation: (typeof allocations)[number];
        nextVersion: number;
      }> = [];
      let skippedAlreadyIssuedCount = 0;

      for (const alloc of allocations) {
        const cardsForApp = existingByApp.get(alloc.applicationId) ?? [];
        const hasPending = cardsForApp.some((c) => c.status === 'PENDING');
        const hasIssued = cardsForApp.some((c) => c.status === 'ISSUED');

        if (hasPending) {
          skippedAlreadyIssuedCount += 1;
          continue;
        }
        if (hasIssued && !input.regenerateIfIssued) {
          skippedAlreadyIssuedCount += 1;
          continue;
        }

        if (hasIssued && input.regenerateIfIssued) {
          await tx.admitCard.updateMany({
            where: {
              applicationId: alloc.applicationId,
              status: { in: ['PENDING', 'ISSUED'] },
            },
            data: { status: 'REPLACED', updatedAt: now },
          });
        }

        const maxVersion = cardsForApp[0]?.cardVersion ?? 0;
        toGenerate.push({ allocation: alloc, nextVersion: maxVersion + 1 });
      }

      if (toGenerate.length === 0) {
        return {
          batchRun: null,
          targetedCount: uniqueAppIds.length,
          queuedCount: 0,
          skippedAlreadyIssuedCount,
          unallocatedApplicationIds,
          message: 'Selected allocated candidates already have pending or issued admit cards.',
        };
      }

      const batchRun = await tx.admitCardBatchRun.create({
        data: {
          batchType: 'TARGETED',
          status: 'PROCESSING',
          totalCards: toGenerate.length,
          startedAt: now,
        },
      });

      const cardRows: Prisma.AdmitCardCreateManyInput[] = [];
      const outboxRows: Prisma.OutboxEventCreateManyInput[] = [];

      for (const item of toGenerate) {
        const admitCardId = randomUUID();
        const alloc = item.allocation;
        cardRows.push({
          id: admitCardId,
          batchRunId: batchRun.id,
          applicationId: alloc.applicationId,
          candidateId: alloc.candidateId,
          rollNumber: alloc.rollNumber,
          centreCode: alloc.centreShift.centre.code,
          shiftCode: alloc.centreShift.shiftCode,
          seatNumber: alloc.seatNumber,
          cardVersion: item.nextVersion,
          qrToken: randomUUID(),
          status: 'PENDING',
          priority: PRIORITY_LEVELS.BULK,
        });

        const envelope = createEventEnvelope({
          eventType: EVENT_TYPES.ADMIT_CARD_REQUESTED,
          schemaVersion: 1,
          correlationId,
          occurredAt: now,
          producer: 'examination-service',
          aggregateId: admitCardId,
          payload: {
            admitCardId,
            batchRunId: batchRun.id,
            applicationId: alloc.applicationId,
            cardVersion: item.nextVersion,
            priority: PRIORITY_LEVELS.BULK,
          },
        });

        outboxRows.push({
          id: envelope.eventId,
          aggregateId: admitCardId,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.ADMIT_CARD_REQUESTED,
          priority: PRIORITY_LEVELS.BULK,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        });
      }

      await tx.admitCard.createMany({ data: cardRows });
      await tx.outboxEvent.createMany({ data: outboxRows });

      return {
        batchRun,
        targetedCount: uniqueAppIds.length,
        queuedCount: cardRows.length,
        skippedAlreadyIssuedCount,
        unallocatedApplicationIds,
        message: `Queued ${cardRows.length} targeted admit card(s) without triggering global bulk generation.`,
      };
    });
  }

  async handlePhotoUpdatedEvent(params: {
    eventId: string;
    correlationId: string;
    payload: ApplicationPhotoUpdatedPayload;
  }) {
    const now = await this.clock.now();
    return this.prisma.$transaction(async (tx) => {
      const already = await tx.processedEvent.findUnique({
        where: {
          eventId_consumerName: {
            eventId: params.eventId,
            consumerName: 'examination-admit-card-worker',
          },
        },
      });
      if (already) return { outcome: 'DEDUPLICATED_EVENT' as const };

      await tx.processedEvent.create({
        data: {
          eventId: params.eventId,
          consumerName: 'examination-admit-card-worker',
        },
      });

      await tx.eligibleApplicant.updateMany({
        where: { candidateId: params.payload.candidateId },
        data: { photoKey: params.payload.photoKey },
      });

      const allocation = await tx.seatAllocation.findFirst({
        where: {
          candidateId: params.payload.candidateId,
          status: 'ACTIVE',
        },
        include: {
          centreShift: { include: { centre: true } },
        },
      });
      if (!allocation) {
        return { outcome: 'PHOTO_SYNCED_NO_ALLOCATION' as const };
      }

      const existingCards = await tx.admitCard.findMany({
        where: { applicationId: allocation.applicationId },
        orderBy: { cardVersion: 'desc' },
      });
      if (existingCards.length === 0) {
        return { outcome: 'PHOTO_SYNCED_BEFORE_GENERATION' as const };
      }

      const regenerated = await this.enqueuePriorityRegenerationTx(tx, {
        applicationId: allocation.applicationId,
        candidateId: allocation.candidateId,
        rollNumber: allocation.rollNumber,
        centreCode: allocation.centreShift.centre.code,
        shiftCode: allocation.centreShift.shiftCode,
        seatNumber: allocation.seatNumber,
        expectedPhotoKey: params.payload.photoKey,
        correlationId: params.correlationId,
        now,
      });

      return { outcome: 'PRIORITY_REGENERATION_QUEUED' as const, admitCardId: regenerated.id, cardVersion: regenerated.cardVersion };
    });
  }

  async triggerPriorityRegenerationForApplication(
    applicationId: string,
    correlationId: string,
    overridePhotoKey?: string,
  ) {
    const now = await this.clock.now();
    return this.prisma.$transaction(async (tx) => {
      const allocation = await tx.seatAllocation.findUnique({
        where: { applicationId },
        include: {
          centreShift: { include: { centre: true } },
        },
      });
      if (!allocation || allocation.status !== 'ACTIVE') {
        throw new ExamDomainError(409, 'Candidate does not have an ACTIVE seat allocation');
      }
      if (overridePhotoKey) {
        await tx.eligibleApplicant.updateMany({
          where: { applicationId },
          data: { photoKey: overridePhotoKey },
        });
      }
      const applicant = await tx.eligibleApplicant.findUnique({
        where: { applicationId },
        select: { photoKey: true },
      });
      return this.enqueuePriorityRegenerationTx(tx, {
        applicationId,
        candidateId: allocation.candidateId,
        rollNumber: allocation.rollNumber,
        centreCode: allocation.centreShift.centre.code,
        shiftCode: allocation.centreShift.shiftCode,
        seatNumber: allocation.seatNumber,
        expectedPhotoKey: applicant?.photoKey ?? null,
        correlationId,
        now,
      });
    });
  }

  private async enqueuePriorityRegenerationTx(
    tx: Prisma.TransactionClient,
    params: {
      applicationId: string;
      candidateId: string;
      rollNumber: string;
      centreCode: string;
      shiftCode: string;
      seatNumber: number;
      expectedPhotoKey: string | null;
      correlationId: string;
      now: Date;
    },
  ) {
    await tx.admitCard.updateMany({
      where: {
        applicationId: params.applicationId,
        status: { in: ['PENDING', 'ISSUED'] },
      },
      data: { status: 'REPLACED', updatedAt: params.now },
    });

    const latest = await tx.admitCard.findFirst({
      where: { applicationId: params.applicationId },
      orderBy: { cardVersion: 'desc' },
    });
    const nextVersion = (latest?.cardVersion ?? 0) + 1;

    const batchRun = await tx.admitCardBatchRun.create({
      data: {
        batchType: 'PRIORITY_PHOTO',
        status: 'PROCESSING',
        totalCards: 1,
        startedAt: params.now,
      },
    });

    const cardId = randomUUID();
    const card = await tx.admitCard.create({
      data: {
        id: cardId,
        batchRunId: batchRun.id,
        applicationId: params.applicationId,
        candidateId: params.candidateId,
        rollNumber: params.rollNumber,
        centreCode: params.centreCode,
        shiftCode: params.shiftCode,
        seatNumber: params.seatNumber,
        cardVersion: nextVersion,
        qrToken: randomUUID(),
        status: 'PENDING',
        photoKeyUsed: params.expectedPhotoKey,
        priority: PRIORITY_LEVELS.URGENT,
      },
    });

    const env = createEventEnvelope({
      eventType: EVENT_TYPES.ADMIT_CARD_REQUESTED,
      schemaVersion: 1,
      correlationId: params.correlationId,
      occurredAt: params.now,
      producer: 'examination-service',
      aggregateId: cardId,
      payload: {
        admitCardId: cardId,
        batchRunId: batchRun.id,
        applicationId: params.applicationId,
        cardVersion: nextVersion,
        priority: PRIORITY_LEVELS.URGENT,
        expectedPhotoKey: params.expectedPhotoKey,
      },
    });

    await tx.outboxEvent.create({
      data: {
        id: env.eventId,
        aggregateId: cardId,
        eventType: env.eventType,
        schemaVersion: env.schemaVersion,
        routingKey: EVENT_TYPES.ADMIT_CARD_REQUESTED,
        priority: PRIORITY_LEVELS.URGENT,
        payload: env as unknown as Prisma.InputJsonValue,
        status: 'PENDING',
      },
    });

    return card;
  }

  async processAdmitCardJob(params: {
    admitCardId: string;
    eventId: string;
    correlationId: string;
    expectedPhotoKey?: string | null;
    delayMs?: number;
  }) {
    const card = await this.prisma.admitCard.findUnique({
      where: { id: params.admitCardId },
    });
    if (!card) {
      this.logger.warn({ admitCardId: params.admitCardId }, 'AdmitCard record not found; skipping');
      return { outcome: 'NOT_FOUND' as const };
    }
    if (card.status === 'ISSUED' && card.pdfS3Key) {
      return { outcome: 'ALREADY_ISSUED' as const };
    }
    if (card.status !== 'PENDING') {
      return { outcome: 'OBSOLETE' as const };
    }

    const effectiveDelay = Math.max(params.delayMs ?? 0, this.processingDelayMs);
    if (effectiveDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, effectiveDelay));
    }

    const [allocation, applicant] = await Promise.all([
      this.prisma.seatAllocation.findUnique({
        where: { applicationId: card.applicationId },
        include: {
          centreShift: {
            include: { centre: true },
          },
        },
      }),
      this.prisma.eligibleApplicant.findUnique({
        where: { applicationId: card.applicationId },
      }),
    ]);

    if (!allocation || !applicant) {
      throw new Error(`Missing allocation or applicant for applicationId ${card.applicationId}`);
    }

    const resolvedPhotoKey = params.expectedPhotoKey ?? applicant.photoKey;
    let photoBuffer: Buffer | null = null;
    let photoSha256: string | null = null;
    if (resolvedPhotoKey) {
      try {
        photoBuffer = await this.objectStore.getPhoto(resolvedPhotoKey);
        photoSha256 = createHash('sha256').update(photoBuffer).digest('hex');
      } catch (err) {
        this.logger.warn(
          { err, photoKey: resolvedPhotoKey, applicationId: card.applicationId },
          'Could not fetch candidate photo from S3; continuing with placeholder box',
        );
      }
    }

    const qrVerifyUrl = `${this.publicVerifyBaseUrl.replace(/\/$/, '')}/verify/${card.qrToken}`;
    const { pdfBuffer, sha256 } = await generateAdmitCardPdf({
      rollNumber: card.rollNumber,
      applicationNumber: applicant.applicationNumber,
      fullName: applicant.fullName ?? `Candidate ${applicant.applicationNumber}`,
      dob: applicant.dob ?? 'N/A',
      requiresGroundFloor: applicant.requiresGroundFloor,
      requiresScribe: applicant.requiresScribe,
      centreCode: allocation.centreShift.centre.code,
      centreName: allocation.centreShift.centre.name,
      districtCode: allocation.centreShift.centre.districtCode,
      shiftCode: allocation.centreShift.shiftCode,
      startsAtIso: allocation.centreShift.startsAt.toISOString(),
      seatNumber: allocation.seatNumber,
      cardVersion: card.cardVersion,
      qrVerifyUrl,
      photoBuffer,
    });

    const pdfS3Key = `admit-cards/${card.applicationId}/v${card.cardVersion}.pdf`;
    await this.objectStore.putPdf(pdfS3Key, pdfBuffer);

    const now = await this.clock.now();

    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; status: string; batch_run_id: string }>
      >`
        SELECT id, status, batch_run_id
        FROM admit_cards
        WHERE id = ${card.id}::uuid
        FOR UPDATE
      `;
      const row = locked[0];
      if (!row || row.status !== 'PENDING') {
        return { outcome: 'ALREADY_ISSUED' as const };
      }

      await tx.admitCard.update({
        where: { id: card.id },
        data: {
          status: 'ISSUED',
          pdfS3Key,
          pdfSha256: sha256,
          photoKeyUsed: resolvedPhotoKey ?? null,
          photoSha256,
          issuedAt: now,
        },
      });

      await tx.processedEvent.upsert({
        where: {
          eventId_consumerName: {
            eventId: params.eventId,
            consumerName: 'examination-admit-card-worker',
          },
        },
        update: {},
        create: {
          eventId: params.eventId,
          consumerName: 'examination-admit-card-worker',
        },
      });

      const issuedEnvelope = createEventEnvelope({
        eventType: EVENT_TYPES.ADMIT_CARD_ISSUED,
        schemaVersion: 1,
        correlationId: params.correlationId,
        occurredAt: now,
        producer: 'examination-service',
        aggregateId: card.id,
        payload: {
          admitCardId: card.id,
          batchRunId: card.batchRunId,
          applicationId: card.applicationId,
          candidateId: card.candidateId,
          rollNumber: card.rollNumber,
          cardVersion: card.cardVersion,
          pdfS3Key,
          issuedAt: now.toISOString(),
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: issuedEnvelope.eventId,
          aggregateId: card.id,
          eventType: issuedEnvelope.eventType,
          schemaVersion: issuedEnvelope.schemaVersion,
          routingKey: EVENT_TYPES.ADMIT_CARD_ISSUED,
          priority: card.priority,
          payload: issuedEnvelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      const remaining = await tx.admitCard.count({
        where: { batchRunId: row.batch_run_id, status: 'PENDING' },
      });
      if (remaining === 0) {
        await tx.admitCardBatchRun.update({
          where: { id: row.batch_run_id },
          data: { status: 'COMPLETED', completedAt: now },
        });
      }

      return { outcome: 'ISSUED' as const, batchRemaining: remaining };
    });

    return result;
  }

  async getBatchStatus(batchId: string) {
    const batch = await this.prisma.admitCardBatchRun.findUnique({
      where: { id: batchId },
    });
    if (!batch) {
      throw new ExamDomainError(404, 'AdmitCardBatchRun not found');
    }

    const grouped = await this.prisma.admitCard.groupBy({
      by: ['status'],
      where: { batchRunId: batchId },
      _count: { _all: true },
    });

    const counts: Record<string, number> = {};
    for (const g of grouped) {
      counts[g.status] = g._count._all;
    }

    const issuedCount = counts.ISSUED ?? 0;
    const pendingCount = counts.PENDING ?? 0;
    const replacedCount = counts.REPLACED ?? 0;
    const withdrawnCount = counts.WITHDRAWN ?? 0;

    return {
      ...batch,
      issuedCount,
      pendingCount,
      replacedCount,
      withdrawnCount,
      status: pendingCount === 0 && batch.totalCards > 0 ? 'COMPLETED' : batch.status,
    };
  }

  async listBatches() {
    const batches = await this.prisma.admitCardBatchRun.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return Promise.all(batches.map((b) => this.getBatchStatus(b.id)));
  }

  async getCandidateCardStatus(applicationId: string) {
    const activeCard = await this.prisma.admitCard.findFirst({
      where: {
        applicationId,
        status: { in: ['PENDING', 'ISSUED'] },
      },
      orderBy: { cardVersion: 'desc' },
    });
    const latest =
      activeCard ??
      (await this.prisma.admitCard.findFirst({
        where: { applicationId },
        orderBy: { cardVersion: 'desc' },
      }));
    if (!latest) {
      throw new ExamDomainError(404, 'No admit card requested for this application yet');
    }
    return {
      ...latest,
      qrVerifyUrl: `${this.publicVerifyBaseUrl.replace(/\/$/, '')}/verify/${latest.qrToken}`,
    };
  }

  async listAdmitCards(params: { search?: string; status?: string; page?: number; limit?: number }) {
    const take = Math.min(Math.max(params.limit ?? 25, 1), 200);
    const page = Math.max(params.page ?? 1, 1);
    const skip = (page - 1) * take;
    const cleanSearch = params.search?.trim();

    const where: Prisma.AdmitCardWhereInput = {
      ...(params.status ? { status: params.status } : {}),
      ...(cleanSearch
        ? { rollNumber: { contains: cleanSearch, mode: 'insensitive' } }
        : {}),
    };

    const [totalCount, cards] = await Promise.all([
      this.prisma.admitCard.count({ where }),
      this.prisma.admitCard.findMany({
        where,
        orderBy: [{ rollNumber: 'asc' }, { cardVersion: 'desc' }],
        skip,
        take,
      }),
    ]);

    return {
      totalCount,
      page,
      limit: take,
      items: cards.map((c) => ({
        ...c,
        qrVerifyUrl: `${this.publicVerifyBaseUrl.replace(/\/$/, '')}/verify/${c.qrToken}`,
      })),
    };
  }

  async getCandidateCardPdf(applicationId: string): Promise<{
    buffer: Buffer;
    rollNumber: string;
    cardVersion: number;
    sha256: string | null;
  }> {
    const card = await this.getCandidateCardStatus(applicationId);
    if (card.status === 'PENDING') {
      throw new ExamDomainError(202, 'Admit card generation is currently in progress', {
        status: card.status,
        cardVersion: card.cardVersion,
      });
    }
    if (card.status !== 'ISSUED' || !card.pdfS3Key) {
      throw new ExamDomainError(409, `Admit card is ${card.status}`, {
        status: card.status,
      });
    }
    const buffer = await this.objectStore.getPdf(card.pdfS3Key);
    return {
      buffer,
      rollNumber: card.rollNumber,
      cardVersion: card.cardVersion,
      sha256: card.pdfSha256,
    };
  }

  async verifyQrToken(qrToken: string) {
    const card = await this.prisma.admitCard.findUnique({
      where: { qrToken },
    });
    if (!card) {
      return {
        valid: false,
        status: 'INVALID',
      };
    }

    const allocation = await this.prisma.seatAllocation.findUnique({
      where: { applicationId: card.applicationId },
      include: {
        centreShift: {
          include: { centre: true },
        },
      },
    });

    const now = await this.clock.now();
    const rollMatchesCurrent = allocation?.rollNumber === card.rollNumber;
    const isValid =
      card.status === 'ISSUED' &&
      allocation?.status === 'ACTIVE' &&
      rollMatchesCurrent;

    const rollMatch = /^PH26-(.+)-S(\d+)-\d+$/.exec(card.rollNumber);
    const rollDerivedCentre = rollMatch?.[1] ?? null;
    const rollDerivedShift = rollMatch?.[2] ? `SHIFT_${rollMatch[2]}` : null;

    // Strict Invariant 10: zero PII, zero photo, zero name/DOB/applicationNumber returned
    return {
      valid: isValid,
      status: card.status,
      cardVersion: card.cardVersion,
      rollNumber: card.rollNumber,
      centreCode:
        card.centreCode ??
        rollDerivedCentre ??
        (rollMatchesCurrent ? allocation?.centreShift.centre.code ?? null : null),
      shiftCode:
        card.shiftCode ??
        rollDerivedShift ??
        (rollMatchesCurrent ? allocation?.centreShift.shiftCode ?? null : null),
      verifiedAt: now.toISOString(),
    };
  }
}
