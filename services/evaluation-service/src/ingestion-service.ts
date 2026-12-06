import { createHash, randomUUID } from 'node:crypto';
import {
  type Clock,
  createEventEnvelope,
  EVENT_TYPES,
  fetchWithRetry,
  type Logger,
  type SheetIngestedPayload,
} from '@parikshahub/shared';
import { extractOmrFromSheetBytes, validateImageStructure } from './omr';
import { Prisma, type PrismaClient } from '../node_modules/.prisma-client';

export class EvalDomainError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export class CorruptSheetError extends Error {
  readonly permanent = true;
  constructor(message: string) {
    super(message);
    this.name = 'CorruptSheetError';
  }
}

export interface SheetObjectStore {
  putSheet(key: string, body: Buffer, contentType: string): Promise<void>;
  getSheet(key: string): Promise<Buffer>;
}

export interface ResolvedRollInfo {
  rollNumber: string;
  applicationId: string;
  candidateId: string;
  fullName?: string | null;
  dob?: string | null;
  centreCode: string;
  shiftCode: string;
  status: string;
}

export interface RollResolver {
  resolveRolls(rollNumbers: string[]): Promise<Map<string, ResolvedRollInfo>>;
}

export class HttpRollResolver implements RollResolver {
  constructor(private readonly examinationUrl: string) {}

  async resolveRolls(rollNumbers: string[]): Promise<Map<string, ResolvedRollInfo>> {
    const map = new Map<string, ResolvedRollInfo>();
    if (rollNumbers.length === 0) return map;

    const res = await fetchWithRetry(
      `${this.examinationUrl}/api/v1/examination/allocations/resolve-rolls`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rollNumbers }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) {
      throw new Error(`Failed resolving rollNumbers from examination-service: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { items: ResolvedRollInfo[] };
    for (const item of body.items) {
      map.set(item.rollNumber, item);
    }
    return map;
  }
}

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function isValidImageMagic(buf: Buffer): boolean {
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47;
  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  return isPng || isJpg;
}

export interface InitBatchInput {
  hubCode: string;
  batchKey: string;
  examScope?: string;
  centreCode: string;
  shiftCode: string;
  expectedCount: number;
  manifestSha256?: string;
}

export interface UploadSheetInput {
  rollNumber: string;
  sequenceNo: number;
  imageSha256: string;
  imageBase64: string;
}

export class SheetIngestionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly objectStore: SheetObjectStore,
    private readonly rollResolver: RollResolver,
    private readonly sheetBucket: string,
  ) {}

  async initBatchSession(input: InitBatchInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.uploadBatchSession.findUnique({
        where: { batchKey: input.batchKey },
      });

      if (existing) {
        const records = await tx.sheetUploadRecord.findMany({
          where: { batchSessionId: existing.id },
          orderBy: { sequenceNo: 'asc' },
          select: { rollNumber: true, sequenceNo: true, outcome: true },
        });
        return {
          session: existing,
          resumed: true,
          duplicateOfBatchId: null as string | null,
          uploadedRollNumbers: records.map((r) => r.rollNumber),
          uploadedCount: records.length,
        };
      }

      let duplicateOfBatchId: string | null = null;
      if (input.manifestSha256) {
        const prior = await tx.uploadBatchSession.findFirst({
          where: {
            manifestSha256: input.manifestSha256,
            status: { in: ['COMPLETED', 'INGESTED'] },
          },
          orderBy: { createdAt: 'asc' },
        });
        if (prior) {
          duplicateOfBatchId = prior.id;
          await tx.uploadBatchSession.update({
            where: { id: prior.id },
            data: { duplicateBatchHits: { increment: 1 } },
          });
        }
      }

      const session = await tx.uploadBatchSession.create({
        data: {
          hubCode: input.hubCode.trim().toUpperCase(),
          batchKey: input.batchKey.trim(),
          examScope: (input.examScope ?? 'GLOBAL').trim().toUpperCase(),
          centreCode: input.centreCode.trim().toUpperCase(),
          shiftCode: input.shiftCode.trim().toUpperCase(),
          expectedCount: input.expectedCount,
          manifestSha256: input.manifestSha256 ?? null,
          status: 'UPLOADING',
        },
      });

      return {
        session,
        resumed: false,
        duplicateOfBatchId,
        uploadedRollNumbers: [] as string[],
        uploadedCount: 0,
      };
    });
  }

  async getBatchStatus(batchId: string) {
    const session = await this.prisma.uploadBatchSession.findUnique({
      where: { id: batchId },
    });
    if (!session) {
      throw new EvalDomainError(404, 'UploadBatchSession not found');
    }

    const [records, sheets] = await Promise.all([
      this.prisma.sheetUploadRecord.findMany({
        where: { batchSessionId: batchId },
        orderBy: { sequenceNo: 'asc' },
      }),
      this.prisma.answerSheet.findMany({
        where: { batchSessionId: batchId },
        select: { id: true, rollNumber: true, ingestionStatus: true, duplicateUploadCount: true },
      }),
    ]);

    const ingestedCount = sheets.filter((s) => s.ingestionStatus === 'INGESTED').length;
    const requiresReviewCount = sheets.filter((s) => s.ingestionStatus === 'REQUIRES_REVIEW').length;
    const corruptCount = sheets.filter((s) => s.ingestionStatus === 'CORRUPT').length;
    const storedCount = records.filter((r) => r.outcome === 'STORED').length;
    const deduplicatedCount = records.length - storedCount;

    return {
      ...session,
      receivedCount: records.length,
      storedCount,
      deduplicatedCount,
      ingestedCount,
      requiresReviewCount,
      corruptCount,
      uploadedRollNumbers: records.map((r) => r.rollNumber),
      effectiveStatus:
        requiresReviewCount > 0 && ingestedCount + requiresReviewCount === storedCount && session.status === 'COMPLETED'
          ? 'REQUIRES_REVIEW'
          : storedCount > 0 && ingestedCount === storedCount && session.status === 'COMPLETED'
            ? 'INGESTED'
            : session.status,
    };
  }

  async listBatches() {
    const sessions = await this.prisma.uploadBatchSession.findMany({
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    return Promise.all(sessions.map((s) => this.getBatchStatus(s.id)));
  }

  async uploadSheet(batchId: string, input: UploadSheetInput, correlationId: string) {
    const session = await this.prisma.uploadBatchSession.findUnique({
      where: { id: batchId },
    });
    if (!session) {
      throw new EvalDomainError(404, 'UploadBatchSession not found');
    }

    const cleanB64 = input.imageBase64.replace(/^data:image\/\w+;base64,/, '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0) {
      throw new EvalDomainError(400, 'Empty answer sheet image');
    }

    const actualSha = sha256Hex(buf);
    if (actualSha !== input.imageSha256.toLowerCase().trim()) {
      throw new EvalDomainError(400, 'Answer sheet checksum mismatch', {
        expected: input.imageSha256.toLowerCase().trim(),
        actual: actualSha,
      });
    }

    // Fast path: check if rollNumber already recorded in this session
    const inBatch = await this.prisma.sheetUploadRecord.findUnique({
      where: {
        batchSessionId_rollNumber: {
          batchSessionId: batchId,
          rollNumber: input.rollNumber,
        },
      },
    });
    if (inBatch) {
      if (inBatch.imageSha256 !== actualSha) {
        throw new EvalDomainError(409, 'Checksum mismatch against existing sheet in batch');
      }
      const existingSheet = await this.prisma.answerSheet.findUnique({
        where: { rollNumber: input.rollNumber },
      });
      return {
        deduplicated: true,
        outcome: 'DEDUPLICATED_IN_BATCH' as const,
        sheet: existingSheet,
      };
    }

    // Verify rollNumber against examination-service (HTTP, zero cross-service DB read)
    const resolvedMap = await this.rollResolver.resolveRolls([input.rollNumber]);
    const resolved = resolvedMap.get(input.rollNumber);
    if (!resolved) {
      throw new EvalDomainError(
        404,
        `Roll number ${input.rollNumber} is not an active allocated candidate`,
      );
    }

    const s3Key = `sheets/${resolved.centreCode}/${resolved.shiftCode}/${input.rollNumber}-${actualSha.slice(0, 12)}.png`;

    // Check canonical sheet before S3 upload to avoid redundant uploads on duplicate batches
    const existingPre = await this.prisma.answerSheet.findUnique({
      where: { rollNumber: input.rollNumber },
    });
    if (!existingPre) {
      await this.objectStore.putSheet(s3Key, buf, 'image/png');
    }

    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM upload_batch_sessions WHERE id = ${batchId}::uuid FOR UPDATE
      `;

      const dupInBatch = await tx.sheetUploadRecord.findUnique({
        where: {
          batchSessionId_rollNumber: {
            batchSessionId: batchId,
            rollNumber: input.rollNumber,
          },
        },
      });
      if (dupInBatch) {
        const sheet = await tx.answerSheet.findUnique({
          where: { rollNumber: input.rollNumber },
        });
        return {
          deduplicated: true,
          outcome: 'DEDUPLICATED_IN_BATCH' as const,
          sheet,
        };
      }

      const existingCanonical = await tx.answerSheet.findUnique({
        where: { rollNumber: input.rollNumber },
      });

      if (existingCanonical) {
        if (existingCanonical.imageSha256 !== actualSha) {
          throw new EvalDomainError(
            409,
            `Checksum mismatch for rollNumber ${input.rollNumber}: canonical sheet has ${existingCanonical.imageSha256}`,
          );
        }

        const updated = await tx.answerSheet.update({
          where: { id: existingCanonical.id },
          data: { duplicateUploadCount: { increment: 1 } },
        });

        await tx.sheetUploadRecord.create({
          data: {
            batchSessionId: batchId,
            rollNumber: input.rollNumber,
            sequenceNo: input.sequenceNo,
            imageSha256: actualSha,
            outcome: 'DEDUPLICATED_CROSS_BATCH',
          },
        });

        return {
          deduplicated: true,
          outcome: 'DEDUPLICATED_CROSS_BATCH' as const,
          sheet: updated,
        };
      }

      // Store new canonical answer sheet + outbox event atomically
      const sheetId = randomUUID();
      const sheet = await tx.answerSheet.create({
        data: {
          id: sheetId,
          batchSessionId: batchId,
          hubCode: session.hubCode,
          examScope: session.examScope,
          rollNumber: input.rollNumber,
          applicationId: resolved.applicationId,
          candidateId: resolved.candidateId,
          candidateName: resolved.fullName ?? null,
          candidateDob: resolved.dob ?? null,
          centreCode: resolved.centreCode,
          shiftCode: resolved.shiftCode,
          sequenceNo: input.sequenceNo,
          imageSha256: actualSha,
          s3Bucket: this.sheetBucket,
          s3Key,
          byteSize: buf.length,
          ingestionStatus: 'UPLOADED',
        },
      });

      await tx.sheetUploadRecord.create({
        data: {
          batchSessionId: batchId,
          rollNumber: input.rollNumber,
          sequenceNo: input.sequenceNo,
          imageSha256: actualSha,
          outcome: 'STORED',
        },
      });

      const payload: SheetIngestedPayload = {
        answerSheetId: sheet.id,
        batchSessionId: batchId,
        rollNumber: sheet.rollNumber,
        s3Bucket: this.sheetBucket,
        s3Key,
        imageSha256: actualSha,
        centreCode: sheet.centreCode,
        shiftCode: sheet.shiftCode,
      };

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.SHEET_INGESTED,
        schemaVersion: 1,
        correlationId,
        occurredAt: now,
        producer: 'evaluation-service',
        aggregateId: sheet.id,
        payload,
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: sheet.id,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.SHEET_INGESTED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return {
        deduplicated: false,
        outcome: 'STORED' as const,
        sheet,
      };
    });
  }

  async uploadSheetChunk(
    batchId: string,
    rollNumber: string,
    chunkIndex: number,
    totalChunks: number,
    chunkBase64: string,
  ) {
    if (chunkIndex < 0 || chunkIndex >= totalChunks) {
      throw new EvalDomainError(400, 'Invalid chunkIndex bounds');
    }
    const session = await this.prisma.uploadBatchSession.findUnique({ where: { id: batchId } });
    if (!session) throw new EvalDomainError(404, 'UploadBatchSession not found');

    await this.prisma.sheetChunkStaging.upsert({
      where: {
        batchSessionId_rollNumber_chunkIndex: {
          batchSessionId: batchId,
          rollNumber,
          chunkIndex,
        },
      },
      update: { totalChunks, chunkBase64 },
      create: {
        batchSessionId: batchId,
        rollNumber,
        chunkIndex,
        totalChunks,
        chunkBase64,
      },
    });

    const received = await this.prisma.sheetChunkStaging.findMany({
      where: { batchSessionId: batchId, rollNumber },
      orderBy: { chunkIndex: 'asc' },
      select: { chunkIndex: true },
    });

    return {
      batchId,
      rollNumber,
      totalChunks,
      receivedChunkIndices: received.map((r) => r.chunkIndex),
    };
  }

  async commitSheetChunks(
    batchId: string,
    rollNumber: string,
    sequenceNo: number,
    imageSha256: string,
    correlationId: string,
  ) {
    const chunks = await this.prisma.sheetChunkStaging.findMany({
      where: { batchSessionId: batchId, rollNumber },
      orderBy: { chunkIndex: 'asc' },
    });
    if (chunks.length === 0) {
      throw new EvalDomainError(404, 'No uploaded chunks found for this sheet');
    }
    const expectedTotal = chunks[0]!.totalChunks;
    const receivedIndices = new Set(chunks.map((c) => c.chunkIndex));
    const missing: number[] = [];
    for (let i = 0; i < expectedTotal; i += 1) {
      if (!receivedIndices.has(i)) missing.push(i);
    }
    if (missing.length > 0) {
      throw new EvalDomainError(409, 'Missing chunks; resume upload before commit', {
        missingChunkIndices: missing,
      });
    }

    const fullBuffer = Buffer.concat(
      chunks.map((c) => Buffer.from(c.chunkBase64, 'base64')),
    );
    const result = await this.uploadSheet(
      batchId,
      {
        rollNumber,
        sequenceNo,
        imageSha256,
        imageBase64: fullBuffer.toString('base64'),
      },
      correlationId,
    );

    await this.prisma.sheetChunkStaging.deleteMany({
      where: { batchSessionId: batchId, rollNumber },
    });

    return result;
  }

  async completeBatch(batchId: string) {
    const session = await this.prisma.uploadBatchSession.findUnique({
      where: { id: batchId },
    });
    if (!session) throw new EvalDomainError(404, 'UploadBatchSession not found');

    const count = await this.prisma.sheetUploadRecord.count({
      where: { batchSessionId: batchId },
    });
    if (count < session.expectedCount) {
      throw new EvalDomainError(
        409,
        `Batch incomplete: received ${count} of ${session.expectedCount} sheets`,
        { receivedCount: count, expectedCount: session.expectedCount },
      );
    }

    const now = await this.clock.now();
    const updated = await this.prisma.uploadBatchSession.update({
      where: { id: batchId },
      data: {
        status: 'COMPLETED',
        completedAt: session.completedAt ?? now,
      },
    });
    return this.getBatchStatus(updated.id);
  }

  async processIngestedSheetEvent(params: {
    eventId: string;
    payload: SheetIngestedPayload;
  }) {
    const existingProcessed = await this.prisma.processedEvent.findUnique({
      where: {
        eventId_consumerName: {
          eventId: params.eventId,
          consumerName: 'evaluation-ingestion-worker',
        },
      },
    });
    if (existingProcessed) {
      return { outcome: 'DEDUPLICATED_EVENT' as const };
    }

    const imageBytes = await this.objectStore.getSheet(params.payload.s3Key);
    const verifiedSha = sha256Hex(imageBytes);
    const validMagic = isValidImageMagic(imageBytes);
    const structure = validMagic
      ? validateImageStructure(imageBytes)
      : { valid: false, reason: 'Invalid image magic bytes (expected PNG or JPEG)' };

    if (verifiedSha !== params.payload.imageSha256 || !validMagic || !structure.valid) {
      const failureReason =
        verifiedSha !== params.payload.imageSha256
          ? `SHA-256 mismatch (expected ${params.payload.imageSha256.slice(0, 12)}, got ${verifiedSha.slice(0, 12)})`
          : structure.reason ?? 'Corrupt or unreadable image header';

      this.logger.error(
        {
          answerSheetId: params.payload.answerSheetId,
          rollNumber: params.payload.rollNumber,
          verifiedSha,
          expectedSha: params.payload.imageSha256,
          validMagic,
          failureReason,
        },
        'Corrupt answer sheet detected; isolating to DLQ and raising operator alert',
      );

      await this.prisma.$transaction(async (tx) => {
        const sheet = await tx.answerSheet.update({
          where: { id: params.payload.answerSheetId },
          data: {
            ingestionStatus: 'CORRUPT',
            failureReason,
            dlqRouted: true,
            retryCount: { increment: 1 },
          },
        });

        await tx.operatorAlert.create({
          data: {
            id: randomUUID(),
            severity: 'HIGH',
            alertType: 'CORRUPT_SHEET_ISOLATED',
            scope: sheet.examScope,
            centreCode: sheet.centreCode,
            shiftCode: sheet.shiftCode,
            batchSessionId: sheet.batchSessionId,
            answerSheetId: sheet.id,
            rollNumber: sheet.rollNumber,
            message: `Corrupt sheet ${sheet.rollNumber} isolated to DLQ: ${failureReason}`,
            details: {
              dlq: 'q.eval.sheet-ingestion.dlq',
              s3Key: sheet.s3Key,
              expectedSha: params.payload.imageSha256,
              verifiedSha,
              validMagic,
              failureReason,
            } as Prisma.InputJsonValue,
          },
        });
      });

      // Permanent failure routes to q.eval.sheet-ingestion.dlq without blocking subsequent valid sheets
      throw new CorruptSheetError(failureReason);
    }

    const now = await this.clock.now();
    return this.prisma.$transaction(async (tx) => {
      const again = await tx.processedEvent.findUnique({
        where: {
          eventId_consumerName: {
            eventId: params.eventId,
            consumerName: 'evaluation-ingestion-worker',
          },
        },
      });
      if (again) return { outcome: 'DEDUPLICATED_EVENT' as const };

      const locked = await tx.$queryRaw<
        Array<{ id: string; ingestion_status: string }>
      >`
        SELECT id, ingestion_status
        FROM answer_sheets
        WHERE id = ${params.payload.answerSheetId}::uuid
        FOR UPDATE
      `;
      const row = locked[0];
      if (!row) {
        return { outcome: 'NOT_FOUND' as const };
      }
      if (row.ingestion_status === 'INGESTED') {
        await tx.processedEvent.create({
          data: {
            eventId: params.eventId,
            consumerName: 'evaluation-ingestion-worker',
          },
        });
        return { outcome: 'ALREADY_INGESTED' as const };
      }

      // Extract 150 OMR responses strictly from standardized ParikshaHubOMR=grid-v1 PNG pixels.
      // Unsupported or unreadable images are NEVER guessed; they remain unscored in REQUIRES_REVIEW.
      const omrExtraction = extractOmrFromSheetBytes(imageBytes);
      if (!omrExtraction.responses) {
        await tx.answerSheet.update({
          where: { id: row.id },
          data: {
            ingestionStatus: 'REQUIRES_REVIEW',
            omrResponses: Prisma.JsonNull,
            ingestedAt: null,
          },
        });

        await tx.processedEvent.create({
          data: {
            eventId: params.eventId,
            consumerName: 'evaluation-ingestion-worker',
          },
        });

        return { outcome: 'REQUIRES_REVIEW' as const };
      }

      await tx.answerSheet.update({
        where: { id: row.id },
        data: {
          ingestionStatus: 'INGESTED',
          omrResponses: omrExtraction.responses,
          ingestedAt: now,
        },
      });

      await tx.processedEvent.create({
        data: {
          eventId: params.eventId,
          consumerName: 'evaluation-ingestion-worker',
        },
      });

      return { outcome: 'INGESTED' as const };
    });
  }

  async listSheets(centreCode?: string, limit = 100) {
    return this.prisma.answerSheet.findMany({
      where: centreCode ? { centreCode: centreCode.toUpperCase() } : undefined,
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 500),
      select: {
        id: true,
        batchSessionId: true,
        hubCode: true,
        rollNumber: true,
        applicationId: true,
        centreCode: true,
        shiftCode: true,
        sequenceNo: true,
        imageSha256: true,
        s3Key: true,
        byteSize: true,
        ingestionStatus: true,
        failureReason: true,
        dlqRouted: true,
        retryCount: true,
        duplicateUploadCount: true,
        ingestedAt: true,
        createdAt: true,
      },
    });
  }

  async getSheetByRoll(rollNumber: string) {
    const sheet = await this.prisma.answerSheet.findUnique({
      where: { rollNumber },
    });
    if (!sheet) throw new EvalDomainError(404, 'AnswerSheet not found for rollNumber');
    return sheet;
  }

  /**
   * Test-only helper that injects a corrupt sheet image directly into S3 and RabbitMQ outbox
   * (bypassing upload-time HTTP magic validation) to verify queue worker isolation & DLQ routing.
   */
  async enqueueCorruptSheetForQueueTest(
    batchId: string,
    input: UploadSheetInput,
    correlationId: string,
  ) {
    const session = await this.prisma.uploadBatchSession.findUnique({
      where: { id: batchId },
    });
    if (!session) throw new EvalDomainError(404, 'UploadBatchSession not found');

    const rawBytes = Buffer.from(input.imageBase64, 'base64');
    const actualSha = sha256Hex(rawBytes);
    const resolvedMap = await this.rollResolver.resolveRolls([input.rollNumber]);
    const resolved = resolvedMap.get(input.rollNumber);
    if (!resolved) {
      throw new EvalDomainError(404, `Roll number ${input.rollNumber} is not an active allocated candidate`);
    }

    const s3Key = `sheets/${resolved.centreCode}/${resolved.shiftCode}/${input.rollNumber}-${actualSha.slice(0, 12)}.bin`;
    await this.objectStore.putSheet(s3Key, rawBytes, 'application/octet-stream');
    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      const sheetId = randomUUID();
      const sheet = await tx.answerSheet.create({
        data: {
          id: sheetId,
          batchSessionId: batchId,
          hubCode: session.hubCode,
          examScope: session.examScope,
          rollNumber: input.rollNumber,
          applicationId: resolved.applicationId,
          candidateId: resolved.candidateId,
          candidateName: resolved.fullName ?? null,
          candidateDob: resolved.dob ?? null,
          centreCode: resolved.centreCode,
          shiftCode: resolved.shiftCode,
          sequenceNo: input.sequenceNo,
          imageSha256: input.imageSha256,
          s3Bucket: this.sheetBucket,
          s3Key,
          byteSize: rawBytes.length,
          ingestionStatus: 'UPLOADED',
        },
      });

      await tx.sheetUploadRecord.create({
        data: {
          batchSessionId: batchId,
          rollNumber: input.rollNumber,
          sequenceNo: input.sequenceNo,
          imageSha256: input.imageSha256,
          outcome: 'ACCEPTED',
        },
      });

      const payload: SheetIngestedPayload = {
        answerSheetId: sheet.id,
        batchSessionId: batchId,
        rollNumber: input.rollNumber,
        s3Bucket: this.sheetBucket,
        s3Key,
        imageSha256: input.imageSha256,
        centreCode: resolved.centreCode,
        shiftCode: resolved.shiftCode,
      };
      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.SHEET_INGESTED,
        schemaVersion: 1,
        correlationId,
        occurredAt: now,
        producer: 'evaluation-service',
        aggregateId: sheet.id,
        payload,
      });
      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: sheet.id,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.SHEET_INGESTED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return { sheetId: sheet.id, s3Key, rollNumber: sheet.rollNumber };
    });
  }

  async listOperatorAlerts(acknowledged?: boolean, scope?: string) {
    return this.prisma.operatorAlert.findMany({
      where: {
        ...(acknowledged !== undefined ? { acknowledged } : {}),
        ...(scope ? { scope: scope.trim().toUpperCase() } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async acknowledgeOperatorAlert(alertId: string, acknowledgedBy: string) {
    const existing = await this.prisma.operatorAlert.findUnique({ where: { id: alertId } });
    if (!existing) throw new EvalDomainError(404, 'OperatorAlert not found');
    const now = await this.clock.now();
    return this.prisma.operatorAlert.update({
      where: { id: alertId },
      data: {
        acknowledged: true,
        acknowledgedBy,
        acknowledgedAt: now,
      },
    });
  }
}
