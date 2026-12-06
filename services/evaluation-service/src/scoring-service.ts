import { randomUUID } from 'node:crypto';
import {
  type AnswerKeyRevisedPayload,
  type Clock,
  createEventEnvelope,
  EVENT_TYPES,
  type Logger,
  type ScoringCompletedPayload,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';
import { EvalDomainError } from './ingestion-service';
import type { OmrChoice } from './omr';
import {
  type AnswerKeyQuestion,
  type AnswerOption,
  buildQuestionExplanations,
  computeShiftNormalisation,
  type QuestionBreakdownItem,
  roundTo2Decimals,
  scoreSheetAgainstKey,
} from './scoring';

export interface CreateAnswerKeyInput {
  scope?: string;
  shiftCode: string;
  stage: 'PROVISIONAL' | 'REVISED';
  revisionReason?: string;
  questions: AnswerKeyQuestion[];
  chunkSize?: number;
  chunkDelayMs?: number;
}

export interface ReviseAnswerKeyInput {
  scope?: string;
  shiftCode: string;
  revisionReason: string;
  changes: Array<{
    questionNo: number;
    correctOptions?: AnswerOption[];
    isDropped?: boolean;
  }>;
  chunkSize?: number;
  chunkDelayMs?: number;
}

function normalizeScope(scope?: string): string {
  return (scope ?? 'GLOBAL').trim().toUpperCase();
}

function normalizeShift(shiftCode: string): string {
  return shiftCode.trim().toUpperCase();
}

function validateFullKeyQuestions(questions: AnswerKeyQuestion[]) {
  if (questions.length !== 150) {
    throw new EvalDomainError(400, `Answer key must contain exactly 150 questions (got ${questions.length})`);
  }
  const seen = new Set<number>();
  for (const q of questions) {
    if (q.questionNo < 1 || q.questionNo > 150) {
      throw new EvalDomainError(400, `Invalid questionNo ${q.questionNo}; must be 1..150`);
    }
    if (seen.has(q.questionNo)) {
      throw new EvalDomainError(400, `Duplicate questionNo ${q.questionNo} in answer key`);
    }
    if (!q.isDropped && q.correctOptions.length === 0) {
      throw new EvalDomainError(400, `Non-dropped question ${q.questionNo} must specify at least 1 correct option`);
    }
    seen.add(q.questionNo);
  }
}

export class ScoringAndNormalisationService {
  private readonly chunkSize: number;
  private readonly chunkDelayMs: number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    options?: { chunkSize?: number; chunkDelayMs?: number },
  ) {
    this.chunkSize = Math.max(options?.chunkSize ?? 2000, 1);
    this.chunkDelayMs = Math.max(options?.chunkDelayMs ?? 0, 0);
  }

  async createAnswerKey(input: CreateAnswerKeyInput, correlationId: string) {
    const scope = normalizeScope(input.scope);
    const shiftCode = normalizeShift(input.shiftCode);
    validateFullKeyQuestions(input.questions);

    const orderedQuestions = [...input.questions].sort((a, b) => a.questionNo - b.questionNo);
    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM answer_keys WHERE scope = ${scope} AND shift_code = ${shiftCode} FOR UPDATE
      `;

      const latest = await tx.answerKey.findFirst({
        where: { scope, shiftCode },
        orderBy: { version: 'desc' },
      });

      if (latest && input.stage === 'PROVISIONAL') {
        throw new EvalDomainError(
          409,
          `Provisional key already exists for ${scope}/${shiftCode} (latest v${latest.version}). Publish a REVISED key instead.`,
        );
      }

      const nextVersion = (latest?.version ?? 0) + 1;
      const answerKey = await tx.answerKey.create({
        data: {
          scope,
          shiftCode,
          version: nextVersion,
          stage: input.stage,
          parentKeyId: latest?.id ?? null,
          revisionReason: input.revisionReason ?? null,
          questions: orderedQuestions as unknown as Prisma.InputJsonValue,
        },
      });

      const pendingSheetCount = await tx.answerSheet.count({
        where: { examScope: scope, shiftCode, ingestionStatus: 'INGESTED' },
      });

      const job = await tx.scoringJob.create({
        data: {
          scope,
          shiftCode,
          answerKeyId: answerKey.id,
          keyVersion: nextVersion,
          stage: input.stage,
          status: 'QUEUED',
          totalSheets: pendingSheetCount,
          scoredSheets: 0,
          chunkSize: input.chunkSize ?? this.chunkSize,
        },
      });

      const payload: AnswerKeyRevisedPayload = {
        scope,
        shiftCode,
        answerKeyId: answerKey.id,
        keyVersion: nextVersion,
        stage: input.stage,
        revisionReason: answerKey.revisionReason,
        scoringJobId: job.id,
        ...(input.chunkSize ? { chunkSize: input.chunkSize } : {}),
        ...(input.chunkDelayMs !== undefined ? { chunkDelayMs: input.chunkDelayMs } : {}),
      };

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.ANSWER_KEY_REVISED,
        schemaVersion: 1,
        correlationId,
        occurredAt: now,
        producer: 'evaluation-service',
        aggregateId: answerKey.id,
        payload,
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: answerKey.id,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.ANSWER_KEY_REVISED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return { answerKey, scoringJob: job };
    });
  }

  async reviseAnswerKey(input: ReviseAnswerKeyInput, correlationId: string) {
    const scope = normalizeScope(input.scope);
    const shiftCode = normalizeShift(input.shiftCode);

    const latest = await this.prisma.answerKey.findFirst({
      where: { scope, shiftCode },
      orderBy: { version: 'desc' },
    });
    if (!latest) {
      throw new EvalDomainError(
        404,
        `No provisional answer key exists for ${scope}/${shiftCode} to revise.`,
      );
    }

    const baseQuestions = (latest.questions as unknown as AnswerKeyQuestion[]).map((q) => ({
      questionNo: q.questionNo,
      correctOptions: [...q.correctOptions],
      isDropped: q.isDropped,
    }));
    const byNo = new Map(baseQuestions.map((q) => [q.questionNo, q]));

    for (const ch of input.changes) {
      const target = byNo.get(ch.questionNo);
      if (!target) {
        throw new EvalDomainError(400, `Question ${ch.questionNo} out of bounds (1..150)`);
      }
      if (ch.correctOptions !== undefined) {
        target.correctOptions = [...ch.correctOptions];
      }
      if (ch.isDropped !== undefined) {
        target.isDropped = ch.isDropped;
      }
    }

    return this.createAnswerKey(
      {
        scope,
        shiftCode,
        stage: 'REVISED',
        revisionReason: input.revisionReason,
        questions: baseQuestions,
        chunkSize: input.chunkSize,
        chunkDelayMs: input.chunkDelayMs,
      },
      correlationId,
    );
  }

  async getCandidateProvisionalKeyView(params: {
    candidateId: string;
    rollNumber?: string;
    resolvedShiftCode?: string | null;
  }) {
    const cleanRoll = params.rollNumber?.trim().toUpperCase();
    const sheet = await this.prisma.answerSheet.findFirst({
      where: cleanRoll
        ? { rollNumber: cleanRoll }
        : { candidateId: params.candidateId },
      orderBy: { createdAt: 'desc' },
      select: {
        examScope: true,
        shiftCode: true,
        rollNumber: true,
        candidateId: true,
        ingestionStatus: true,
      },
    });

    const authoritativeRoll = cleanRoll ?? sheet?.rollNumber ?? null;
    const authoritativeShift = (sheet?.shiftCode ?? params.resolvedShiftCode ?? null)?.toUpperCase() ?? null;
    let authoritativeScope: string | null = sheet?.examScope ?? null;

    if (!authoritativeScope && authoritativeShift) {
      const globalProv = await this.prisma.answerKey.findFirst({
        where: { scope: 'GLOBAL', shiftCode: authoritativeShift, stage: 'PROVISIONAL' },
        orderBy: { version: 'desc' },
        select: { scope: true },
      });
      if (globalProv) {
        authoritativeScope = globalProv.scope;
      }
    }

    if (!authoritativeScope || !authoritativeShift) {
      return {
        provisionalKeyAvailable: false,
        objectionEligible: false,
        reason:
          'No answer sheet or published provisional answer key is linked to your roll number yet.',
        rollNumber: authoritativeRoll,
        examScope: null,
        shiftCode: authoritativeShift,
        keyVersion: null,
        publishedAt: null,
        questions: [],
      };
    }

    const [provisionalKey, revisedKey] = await Promise.all([
      this.prisma.answerKey.findFirst({
        where: { scope: authoritativeScope, shiftCode: authoritativeShift, stage: 'PROVISIONAL' },
        orderBy: { version: 'desc' },
      }),
      this.prisma.answerKey.findFirst({
        where: { scope: authoritativeScope, shiftCode: authoritativeShift, stage: 'REVISED' },
        orderBy: { version: 'desc' },
        select: { id: true, version: true },
      }),
    ]);

    if (!provisionalKey) {
      return {
        provisionalKeyAvailable: false,
        objectionEligible: false,
        reason: `Provisional answer key has not been published yet for scope ${authoritativeScope} (${authoritativeShift}).`,
        rollNumber: authoritativeRoll,
        examScope: authoritativeScope,
        shiftCode: authoritativeShift,
        keyVersion: null,
        publishedAt: null,
        questions: [],
      };
    }

    const questions = (provisionalKey.questions as unknown as AnswerKeyQuestion[])
      .slice()
      .sort((a, b) => a.questionNo - b.questionNo)
      .map((q) => ({
        questionNo: q.questionNo,
        correctOptions: [...q.correctOptions],
        isDropped: Boolean(q.isDropped),
      }));

    return {
      provisionalKeyAvailable: true,
      objectionEligible: !revisedKey,
      reason: revisedKey
        ? 'The provisional objection challenge window is closed because the revised key has already been finalised.'
        : 'Provisional answer key is published and open for question-level challenges (₹100 refundable if upheld).',
      rollNumber: authoritativeRoll,
      examScope: provisionalKey.scope,
      shiftCode: provisionalKey.shiftCode,
      answerKeyId: provisionalKey.id,
      keyVersion: provisionalKey.version,
      publishedAt: provisionalKey.createdAt.toISOString(),
      questions,
    };
  }

  async listAnswerKeys(scope?: string, shiftCode?: string) {
    return this.prisma.answerKey.findMany({
      where: {
        scope: scope ? normalizeScope(scope) : undefined,
        shiftCode: shiftCode ? normalizeShift(shiftCode) : undefined,
      },
      orderBy: [{ scope: 'asc' }, { shiftCode: 'asc' }, { version: 'desc' }],
    });
  }

  async listScoringJobs(scope?: string) {
    return this.prisma.scoringJob.findMany({
      where: scope ? { scope: normalizeScope(scope) } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async getScoringJob(jobId: string) {
    const job = await this.prisma.scoringJob.findUnique({ where: { id: jobId } });
    if (!job) throw new EvalDomainError(404, 'ScoringJob not found');
    return job;
  }

  async resumeScoringJob(jobId: string, correlationId: string) {
    const job = await this.prisma.scoringJob.findUnique({ where: { id: jobId } });
    if (!job) throw new EvalDomainError(404, 'ScoringJob not found');
    const answerKey = await this.prisma.answerKey.findUnique({ where: { id: job.answerKeyId } });
    if (!answerKey) throw new EvalDomainError(404, 'AnswerKey not found for ScoringJob');

    return this.executeChunkedScoringJob({
      answerKey,
      jobId: job.id,
      correlationId,
      eventId: null,
    });
  }

  async resumeIncompleteScoringJobs(correlationId: string) {
    const stuck = await this.prisma.scoringJob.findMany({
      where: { status: { in: ['RUNNING', 'QUEUED'] } },
      orderBy: { createdAt: 'asc' },
    });
    for (const job of stuck) {
      try {
        await this.resumeScoringJob(job.id, correlationId);
      } catch (err) {
        this.logger.error({ err, jobId: job.id }, 'Failed recovering incomplete ScoringJob on startup');
      }
    }
    return stuck.length;
  }

  async processScoringEvent(params: {
    eventId: string;
    correlationId: string;
    payload: AnswerKeyRevisedPayload;
  }) {
    const alreadyProcessed = await this.prisma.processedEvent.findUnique({
      where: {
        eventId_consumerName: {
          eventId: params.eventId,
          consumerName: 'evaluation-scoring-worker',
        },
      },
    });
    if (alreadyProcessed) {
      return { outcome: 'DEDUPLICATED_EVENT' as const };
    }

    const answerKey = await this.prisma.answerKey.findUnique({
      where: { id: params.payload.answerKeyId },
    });
    const job = await this.prisma.scoringJob.findUnique({
      where: { id: params.payload.scoringJobId },
    });
    if (!answerKey || !job) {
      throw new EvalDomainError(404, 'AnswerKey or ScoringJob not found for scoring event');
    }

    return this.executeChunkedScoringJob({
      answerKey,
      jobId: job.id,
      correlationId: params.correlationId,
      eventId: params.eventId,
      chunkSizeOverride: params.payload.chunkSize,
      chunkDelayMsOverride: params.payload.chunkDelayMs,
    });
  }

  private async executeChunkedScoringJob(params: {
    answerKey: { id: string; scope: string; shiftCode: string; version: number; stage: string; questions: unknown };
    jobId: string;
    correlationId: string;
    eventId: string | null;
    chunkSizeOverride?: number;
    chunkDelayMsOverride?: number;
  }) {
    const { answerKey } = params;
    const job = await this.prisma.scoringJob.findUnique({ where: { id: params.jobId } });
    if (!job) throw new EvalDomainError(404, 'ScoringJob not found');
    const effectiveChunkSize = Math.max(
      params.chunkSizeOverride ?? (job.chunkSize > 0 ? job.chunkSize : this.chunkSize),
      1,
    );
    const effectiveDelayMs = Math.max(params.chunkDelayMsOverride ?? this.chunkDelayMs, 0);

    const totalEligibleCount = await this.prisma.answerSheet.count({
      where: {
        examScope: answerKey.scope,
        shiftCode: answerKey.shiftCode,
        ingestionStatus: 'INGESTED',
      },
    });

    const isResume = Boolean(job.startedAt);
    const startedAt = job.startedAt ?? (await this.clock.now());
    await this.prisma.scoringJob.update({
      where: { id: job.id },
      data: {
        status: 'RUNNING',
        startedAt,
        totalSheets: totalEligibleCount,
        chunkSize: effectiveChunkSize,
        ...(isResume ? { resumeCount: { increment: 1 } } : {}),
      },
    });

    const keyQuestions = answerKey.questions as unknown as AnswerKeyQuestion[];
    const remainingSheets = await this.prisma.answerSheet.findMany({
      where: {
        examScope: answerKey.scope,
        shiftCode: answerKey.shiftCode,
        ingestionStatus: 'INGESTED',
        scores: { none: { answerKeyId: answerKey.id } },
      },
      orderBy: { rollNumber: 'asc' },
    });

    let newlyScored = 0;
    for (let i = 0; i < remainingSheets.length; i += effectiveChunkSize) {
      const slice = remainingSheets.slice(i, i + effectiveChunkSize);
      const chunkRecords: Prisma.SheetScoreCreateManyInput[] = [];
      let lastRollInChunk = job.checkpointRoll;

      for (const sheet of slice) {
        lastRollInChunk = sheet.rollNumber;
        const rawResponses = Array.isArray(sheet.omrResponses)
          ? (sheet.omrResponses as unknown as OmrChoice[])
          : [];
        if (rawResponses.length !== 150) {
          this.logger.warn(
            { rollNumber: sheet.rollNumber, len: rawResponses.length },
            'Skipping sheet without 150 extracted OMR responses',
          );
          continue;
        }

        const scored = scoreSheetAgainstKey(rawResponses, keyQuestions);
        chunkRecords.push({
          id: randomUUID(),
          scoringJobId: job.id,
          answerSheetId: sheet.id,
          answerKeyId: answerKey.id,
          scope: answerKey.scope,
          shiftCode: answerKey.shiftCode,
          rollNumber: sheet.rollNumber,
          applicationId: sheet.applicationId,
          candidateId: sheet.candidateId,
          candidateDob: sheet.candidateDob,
          keyVersion: answerKey.version,
          stage: answerKey.stage,
          correctCount: scored.correctCount,
          wrongCount: scored.wrongCount,
          blankCount: scored.blankCount,
          droppedCount: scored.droppedCount,
          rawMarks: scored.rawMarks,
          questionBreakdown: scored.questionBreakdown as unknown as Prisma.InputJsonValue,
          s3Bucket: sheet.s3Bucket,
          s3Key: sheet.s3Key,
          imageSha256: sheet.imageSha256,
        });
      }

      newlyScored += chunkRecords.length;
      await this.prisma.$transaction(async (tx) => {
        if (chunkRecords.length > 0) {
          // DB uniqueness on (answer_sheet_id, answer_key_id) & (answer_sheet_id, key_version) prevents duplicates
          await tx.sheetScore.createMany({
            data: chunkRecords,
            skipDuplicates: true,
          });
        }
        const scoredSoFar = await tx.sheetScore.count({
          where: { answerKeyId: answerKey.id },
        });
        await tx.scoringJob.update({
          where: { id: job.id },
          data: {
            scoredSheets: scoredSoFar,
            totalSheets: totalEligibleCount,
            checkpointRoll: lastRollInChunk,
          },
        });
      });

      if (effectiveDelayMs > 0 && i + effectiveChunkSize < remainingSheets.length) {
        await new Promise((resolve) => setTimeout(resolve, effectiveDelayMs));
      }
    }

    const completedAt = await this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      const finalScoredCount = await tx.sheetScore.count({
        where: { answerKeyId: answerKey.id },
      });

      await tx.scoringJob.update({
        where: { id: job.id },
        data: {
          status: 'COMPLETED',
          totalSheets: totalEligibleCount,
          scoredSheets: finalScoredCount,
          completedAt,
        },
      });

      if (params.eventId) {
        await tx.processedEvent.upsert({
          where: {
            eventId_consumerName: {
              eventId: params.eventId,
              consumerName: 'evaluation-scoring-worker',
            },
          },
          update: {},
          create: {
            eventId: params.eventId,
            consumerName: 'evaluation-scoring-worker',
          },
        });
      }
    });

    // Attempt automatic normalisation only if all shifts in scope are complete & aligned on stage
    let autoNormalisedVersion: number | null = null;
    try {
      const run = await this.runNormalisation(answerKey.scope, params.correlationId);
      autoNormalisedVersion = run.version;
    } catch (err) {
      if (err instanceof EvalDomainError && err.statusCode === 409) {
        this.logger.info(
          { scope: answerKey.scope, reason: err.message },
          'Deferring normalisation until all shifts in scope align and complete scoring',
        );
      } else {
        throw err;
      }
    }

    return {
      outcome: 'SCORED' as const,
      scoredSheets: newlyScored,
      autoNormalisedVersion,
    };
  }

  /**
   * Computes versioned normalisation after verifying strict cross-shift completeness:
   * - No pending UPLOADED or CORRUPT sheets in scope.
   * - Every shift with sheets has a latest AnswerKey.
   * - Shifts do NOT mix PROVISIONAL and REVISED key stages (prevents half-revised bugs).
   * - Every INGESTED sheet in every shift has a SheetScore matching that shift's latest keyId.
   */
  async runNormalisation(rawScope: string | undefined, correlationId: string) {
    const scope = normalizeScope(rawScope);
    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      const sheets = await tx.answerSheet.findMany({
        where: { examScope: scope },
        orderBy: [{ shiftCode: 'asc' }, { rollNumber: 'asc' }],
      });

      if (sheets.length === 0) {
        throw new EvalDomainError(409, `No answer sheets exist in scope ${scope}`);
      }

      const notIngested = sheets.filter((s) => s.ingestionStatus !== 'INGESTED');
      if (notIngested.length > 0) {
        const requiresReviewCount = notIngested.filter((s) => s.ingestionStatus === 'REQUIRES_REVIEW').length;
        const corruptCount = notIngested.filter((s) => s.ingestionStatus === 'CORRUPT').length;
        const pendingCount = notIngested.length - requiresReviewCount - corruptCount;
        throw new EvalDomainError(
          409,
          `Completeness check failed: ${notIngested.length} sheet(s) are not ready for normalisation (requiresReview=${requiresReviewCount}, corrupt=${corruptCount}, pending=${pendingCount})`,
          {
            requiresReviewCount,
            corruptCount,
            pendingCount,
            sampleRolls: notIngested.slice(0, 5).map((s) => ({
              rollNumber: s.rollNumber,
              ingestionStatus: s.ingestionStatus,
            })),
          },
        );
      }

      const activeShifts = [...new Set(sheets.map((s) => s.shiftCode))].sort();
      const latestKeysByShift = new Map<
        string,
        { id: string; version: number; stage: string }
      >();

      for (const shiftCode of activeShifts) {
        const latestKey = await tx.answerKey.findFirst({
          where: { scope, shiftCode },
          orderBy: { version: 'desc' },
          select: { id: true, version: true, stage: true },
        });
        if (!latestKey) {
          throw new EvalDomainError(
            409,
            `Missing answer key for shift ${shiftCode} in scope ${scope}`,
            { missingShift: shiftCode },
          );
        }
        latestKeysByShift.set(shiftCode, latestKey);
      }

      // Guard against mixed provisional & revised stages across shifts
      const stages = new Set(Array.from(latestKeysByShift.values()).map((k) => k.stage));
      if (stages.size > 1) {
        const summary = Object.fromEntries(
          Array.from(latestKeysByShift.entries()).map(([sc, k]) => [
            sc,
            { keyVersion: k.version, stage: k.stage },
          ]),
        );
        throw new EvalDomainError(
          409,
          `Completeness check failed: mixed answer key stages across shifts in ${scope}`,
          { shifts: summary },
        );
      }
      const unifiedStage = Array.from(stages)[0]! as 'PROVISIONAL' | 'REVISED';

      // Verify every ingested sheet is scored against its shift's latest AnswerKey
      const latestKeyIds = Array.from(latestKeysByShift.values()).map((k) => k.id);
      const matchingScores = await tx.sheetScore.findMany({
        where: {
          scope,
          answerKeyId: { in: latestKeyIds },
        },
      });
      const scoreBySheetId = new Map(matchingScores.map((s) => [s.answerSheetId, s]));

      const missingRollScores = sheets
        .filter((s) => !scoreBySheetId.has(s.id))
        .map((s) => ({ rollNumber: s.rollNumber, shiftCode: s.shiftCode }));
      if (missingRollScores.length > 0) {
        throw new EvalDomainError(
          409,
          `Completeness check failed: ${missingRollScores.length} sheet(s) not yet scored against the latest shift key`,
          { missingRollScores: missingRollScores.slice(0, 10) },
        );
      }

      const computed = computeShiftNormalisation(
        sheets.map((sheet) => {
          const score = scoreBySheetId.get(sheet.id)!;
          return {
            sheetScoreId: score.id,
            answerSheetId: sheet.id,
            answerKeyId: score.answerKeyId,
            keyVersion: score.keyVersion,
            shiftCode: sheet.shiftCode,
            rollNumber: sheet.rollNumber,
            applicationId: sheet.applicationId,
            candidateId: sheet.candidateId,
            candidateDob: sheet.candidateDob,
            rawMarks: score.rawMarks,
            wrongCount: score.wrongCount,
          };
        }),
      );

      const latestRun = await tx.normalisationRun.findFirst({
        where: { scope },
        orderBy: { version: 'desc' },
      });
      const nextNormVersion = (latestRun?.version ?? 0) + 1;

      const answerKeyVersions = Object.fromEntries(
        Array.from(latestKeysByShift.entries()).map(([sc, k]) => [sc, k.version]),
      );

      const normRun = await tx.normalisationRun.create({
        data: {
          scope,
          version: nextNormVersion,
          stage: unifiedStage,
          status: 'COMPLETED',
          totalSheets: computed.totalSheets,
          overallMean: computed.overallMean,
          overallStdDev: computed.overallStdDev,
          zeroStdDevFallback: computed.zeroStdDevFallback,
          shiftStats: computed.shiftStats as unknown as Prisma.InputJsonValue,
          answerKeyVersions: answerKeyVersions as unknown as Prisma.InputJsonValue,
        },
      });

      await tx.normalisedScore.createMany({
        data: computed.rankedRows.map((row) => ({
          id: randomUUID(),
          normalisationRunId: normRun.id,
          normalisationVersion: nextNormVersion,
          sheetScoreId: row.sheetScoreId,
          answerSheetId: row.answerSheetId,
          answerKeyId: row.answerKeyId,
          keyVersion: row.keyVersion,
          scope,
          shiftCode: row.shiftCode,
          rollNumber: row.rollNumber,
          applicationId: row.applicationId,
          candidateId: row.candidateId,
          candidateDob: row.candidateDob,
          rawMarks: row.rawMarks,
          wrongCount: row.wrongCount,
          normalisedMarks: row.normalisedMarks,
          meritRank: row.meritRank,
        })),
      });

      const payload: ScoringCompletedPayload = {
        scope,
        normalisationRunId: normRun.id,
        normalisationVersion: nextNormVersion,
        stage: unifiedStage,
        totalSheets: computed.totalSheets,
        overallMean: computed.overallMean,
        overallStdDev: computed.overallStdDev,
        shiftCodes: activeShifts,
        answerKeyVersions,
      };

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.SCORING_COMPLETED,
        schemaVersion: 1,
        correlationId,
        occurredAt: now,
        producer: 'evaluation-service',
        aggregateId: normRun.id,
        payload,
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: normRun.id,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.SCORING_COMPLETED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return normRun;
    });
  }

  async listNormalisationRuns(scope?: string) {
    return this.prisma.normalisationRun.findMany({
      where: scope ? { scope: normalizeScope(scope) } : undefined,
      orderBy: [{ scope: 'asc' }, { version: 'desc' }],
    });
  }

  async getAdminMeritPreview(rawScope?: string, version?: number) {
    const scope = normalizeScope(rawScope);
    const run = version
      ? await this.prisma.normalisationRun.findUnique({
          where: { scope_version: { scope, version } },
        })
      : await this.prisma.normalisationRun.findFirst({
          where: { scope },
          orderBy: { version: 'desc' },
        });
    if (!run) {
      throw new EvalDomainError(404, `No NormalisationRun found for scope ${scope}`);
    }

    const scores = await this.prisma.normalisedScore.findMany({
      where: { normalisationRunId: run.id },
      orderBy: { meritRank: 'asc' },
      include: {
        sheetScore: {
          select: {
            correctCount: true,
            blankCount: true,
            droppedCount: true,
            s3Bucket: true,
            s3Key: true,
            imageSha256: true,
            stage: true,
          },
        },
      },
    });

    return {
      previewOnly: true,
      published: false,
      run,
      items: scores.map((row) => ({
        meritRank: row.meritRank,
        rollNumber: row.rollNumber,
        shiftCode: row.shiftCode,
        applicationId: row.applicationId,
        candidateId: row.candidateId,
        candidateDob: row.candidateDob,
        rawMarks: row.rawMarks,
        normalisedMarks: row.normalisedMarks,
        correctCount: row.sheetScore.correctCount,
        wrongCount: row.wrongCount,
        blankCount: row.sheetScore.blankCount,
        droppedCount: row.sheetScore.droppedCount,
        provenance: {
          s3Bucket: row.sheetScore.s3Bucket,
          s3Key: row.sheetScore.s3Key,
          imageSha256: row.sheetScore.imageSha256,
          answerKeyId: row.answerKeyId,
          keyVersion: row.keyVersion,
          stage: row.sheetScore.stage,
          normalisationRunId: run.id,
          normalisationVersion: run.version,
        },
      })),
    };
  }

  async getSheetScoreDiff(rollNumber: string, fromKeyVersion?: number, toKeyVersion?: number) {
    const sheet = await this.prisma.answerSheet.findUnique({ where: { rollNumber } });
    if (!sheet) {
      throw new EvalDomainError(404, `AnswerSheet not found for rollNumber ${rollNumber}`);
    }

    const scores = await this.prisma.sheetScore.findMany({
      where: { answerSheetId: sheet.id },
      orderBy: { keyVersion: 'asc' },
    });
    if (scores.length === 0) {
      throw new EvalDomainError(404, `No scored versions exist yet for rollNumber ${rollNumber}`);
    }

    const oldScore =
      fromKeyVersion !== undefined
        ? scores.find((s) => s.keyVersion === fromKeyVersion)
        : scores[0];
    const newScore =
      toKeyVersion !== undefined
        ? scores.find((s) => s.keyVersion === toKeyVersion)
        : scores[scores.length - 1];

    if (!oldScore || !newScore) {
      throw new EvalDomainError(404, 'Requested score versions not found for rollNumber');
    }

    const [oldNorm, newNorm] = await Promise.all([
      this.prisma.normalisedScore.findFirst({
        where: { sheetScoreId: oldScore.id },
        orderBy: { normalisationVersion: 'desc' },
      }),
      this.prisma.normalisedScore.findFirst({
        where: { sheetScoreId: newScore.id },
        orderBy: { normalisationVersion: 'desc' },
      }),
    ]);

    const changedQuestions = buildQuestionExplanations(
      oldScore.questionBreakdown as unknown as QuestionBreakdownItem[],
      newScore.questionBreakdown as unknown as QuestionBreakdownItem[],
    );

    return {
      rollNumber: sheet.rollNumber,
      scope: sheet.examScope,
      shiftCode: sheet.shiftCode,
      fromVersion: {
        keyVersion: oldScore.keyVersion,
        answerKeyId: oldScore.answerKeyId,
        stage: oldScore.stage,
        rawMarks: oldScore.rawMarks,
        correctCount: oldScore.correctCount,
        wrongCount: oldScore.wrongCount,
        blankCount: oldScore.blankCount,
        droppedCount: oldScore.droppedCount,
        normalisedMarks: oldNorm?.normalisedMarks ?? null,
        normalisationVersion: oldNorm?.normalisationVersion ?? null,
        meritRank: oldNorm?.meritRank ?? null,
      },
      toVersion: {
        keyVersion: newScore.keyVersion,
        answerKeyId: newScore.answerKeyId,
        stage: newScore.stage,
        rawMarks: newScore.rawMarks,
        correctCount: newScore.correctCount,
        wrongCount: newScore.wrongCount,
        blankCount: newScore.blankCount,
        droppedCount: newScore.droppedCount,
        normalisedMarks: newNorm?.normalisedMarks ?? null,
        normalisationVersion: newNorm?.normalisationVersion ?? null,
        meritRank: newNorm?.meritRank ?? null,
      },
      rawDelta: roundTo2Decimals(newScore.rawMarks - oldScore.rawMarks),
      normalisedDelta:
        oldNorm && newNorm
          ? roundTo2Decimals(newNorm.normalisedMarks - oldNorm.normalisedMarks)
          : null,
      totalChangedQuestions: changedQuestions.length,
      changedQuestions,
      provenance: {
        s3Bucket: sheet.s3Bucket,
        s3Key: sheet.s3Key,
        imageSha256: sheet.imageSha256,
        latestAnswerKeyId: newScore.answerKeyId,
        latestKeyVersion: newScore.keyVersion,
        latestNormalisationRunId: newNorm?.normalisationRunId ?? null,
        latestNormalisationVersion: newNorm?.normalisationVersion ?? null,
      },
    };
  }

  async exportNormalisationRunForPublication(runId: string) {
    const run = await this.prisma.normalisationRun.findUnique({ where: { id: runId } });
    if (!run) {
      throw new EvalDomainError(404, 'NormalisationRun not found');
    }

    const normalisedRows = await this.prisma.normalisedScore.findMany({
      where: { normalisationRunId: runId },
      orderBy: { meritRank: 'asc' },
      include: {
        sheetScore: true,
      },
    });

    const items = await Promise.all(
      normalisedRows.map(async (row) => {
        // Build diff against provisional key (version 1) if multiple versions exist
        const allSheetScores = await this.prisma.sheetScore.findMany({
          where: { answerSheetId: row.answerSheetId, keyVersion: { lte: row.keyVersion } },
          orderBy: { keyVersion: 'asc' },
        });
        const firstScore = allSheetScores[0];
        const diff =
          firstScore && firstScore.id !== row.sheetScoreId
            ? buildQuestionExplanations(
                firstScore.questionBreakdown as unknown as QuestionBreakdownItem[],
                row.sheetScore.questionBreakdown as unknown as QuestionBreakdownItem[],
              )
            : [];

        return {
          rollNumber: row.rollNumber,
          applicationId: row.applicationId,
          candidateId: row.candidateId,
          candidateDob: row.candidateDob,
          shiftCode: row.shiftCode,
          rawMarks: row.rawMarks,
          wrongCount: row.wrongCount,
          normalisedMarks: row.normalisedMarks,
          meritRank: row.meritRank,
          answerKeyId: row.answerKeyId,
          keyVersion: row.keyVersion,
          s3Bucket: row.sheetScore.s3Bucket,
          s3Key: row.sheetScore.s3Key,
          imageSha256: row.sheetScore.imageSha256,
          scoreDiff: {
            provisionalRawMarks: firstScore?.rawMarks ?? row.rawMarks,
            revisedRawMarks: row.rawMarks,
            rawDelta: roundTo2Decimals(row.rawMarks - (firstScore?.rawMarks ?? row.rawMarks)),
            changedQuestions: diff,
          },
        };
      }),
    );

    const expectedCandidates = await this.prisma.answerSheet.count({
      where: { examScope: run.scope },
    });

    return {
      run: {
        ...run,
        expectedCandidates,
        completenessVerified: run.totalSheets === expectedCandidates,
      },
      items,
    };
  }

  async getEvaluationOverview(rawScope?: string) {
    const scope = rawScope ? normalizeScope(rawScope) : undefined;
    const sheetWhere = scope ? { examScope: scope } : undefined;
    const keyWhere = scope ? { scope } : undefined;

    const [
      totalBatches,
      totalSheets,
      ingestedSheets,
      requiresReviewSheets,
      corruptSheets,
      uploadedSheets,
      answerKeysCount,
      scoringJobsCount,
      completedJobsCount,
      latestNormRun,
    ] = await Promise.all([
      this.prisma.uploadBatchSession.count({ where: keyWhere ? { examScope: scope } : undefined }),
      this.prisma.answerSheet.count({ where: sheetWhere }),
      this.prisma.answerSheet.count({ where: { ...sheetWhere, ingestionStatus: 'INGESTED' } }),
      this.prisma.answerSheet.count({ where: { ...sheetWhere, ingestionStatus: 'REQUIRES_REVIEW' } }),
      this.prisma.answerSheet.count({ where: { ...sheetWhere, ingestionStatus: 'CORRUPT' } }),
      this.prisma.answerSheet.count({ where: { ...sheetWhere, ingestionStatus: 'UPLOADED' } }),
      this.prisma.answerKey.count({ where: keyWhere }),
      this.prisma.scoringJob.count({ where: keyWhere }),
      this.prisma.scoringJob.count({ where: { ...keyWhere, status: 'COMPLETED' } }),
      this.prisma.normalisationRun.findFirst({
        where: keyWhere,
        orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
      }),
    ]);

    return {
      scope: scope ?? 'ALL',
      totalBatches,
      totalSheets,
      ingestedSheets,
      requiresReviewSheets,
      corruptSheets,
      uploadedSheets,
      answerKeysCount,
      scoringJobsCount,
      completedJobsCount,
      latestNormalisationRun: latestNormRun,
    };
  }
}
