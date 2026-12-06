import { randomUUID } from 'node:crypto';
import {
  type Clock,
  createEventEnvelope,
  EVENT_TYPES,
  type Logger,
  type ScoringCompletedPayload,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';

export class ResultDomainError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface ExportedNormalisationResponse {
  run: {
    id: string;
    scope: string;
    version: number;
    stage: string;
    totalSheets: number;
    expectedCandidates?: number;
    answerKeyVersions?: unknown;
    completenessVerified?: boolean;
    overallMean: number;
    overallStdDev: number;
  };
  items: Array<{
    rollNumber: string;
    applicationId: string | null;
    candidateId: string | null;
    candidateDob: string | null;
    shiftCode: string;
    rawMarks: number;
    wrongCount: number;
    normalisedMarks: number;
    meritRank: number;
    answerKeyId: string;
    keyVersion: number;
    s3Bucket: string;
    s3Key: string;
    imageSha256: string;
    scoreDiff: unknown;
  }>;
}

export interface EvaluationExporter {
  fetchNormalisationRun(runId: string): Promise<ExportedNormalisationResponse>;
}

export class HttpEvaluationExporter implements EvaluationExporter {
  constructor(
    private readonly evaluationUrl: string,
    private readonly internalToken?: string,
  ) {}

  async fetchNormalisationRun(runId: string): Promise<ExportedNormalisationResponse> {
    const headers: Record<string, string> = {};
    if (this.internalToken) {
      headers['x-internal-service-token'] = this.internalToken;
    }
    const res = await fetch(
      `${this.evaluationUrl.replace(/\/$/, '')}/internal/evaluation/normalisation-runs/${runId}/export`,
      { headers, signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) {
      throw new Error(`Failed exporting normalisation run ${runId}: HTTP ${res.status}`);
    }
    return (await res.json()) as ExportedNormalisationResponse;
  }
}

export interface ResultCacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { EX?: number }): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export class ResultProjectionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly exporter: EvaluationExporter,
    private readonly cache?: ResultCacheClient,
  ) {}

  async handleScoringCompletedEvent(params: {
    eventId: string;
    payload: ScoringCompletedPayload;
  }) {
    const existing = await this.prisma.processedEvent.findUnique({
      where: {
        eventId_consumerName: {
          eventId: params.eventId,
          consumerName: 'result-projection-consumer',
        },
      },
    });
    if (existing) {
      return { outcome: 'DEDUPLICATED_EVENT' as const };
    }

    const exported = await this.exporter.fetchNormalisationRun(params.payload.normalisationRunId);

    await this.prisma.$transaction(async (tx) => {
      const again = await tx.processedEvent.findUnique({
        where: {
          eventId_consumerName: {
            eventId: params.eventId,
            consumerName: 'result-projection-consumer',
          },
        },
      });
      if (again) return;

      const existingRun = await tx.resultPublicationRun.findUnique({
        where: { normalisationRunId: exported.run.id },
      });

      if (!existingRun) {
        const pubId = randomUUID();
        await tx.resultPublicationRun.create({
          data: {
            id: pubId,
            scope: exported.run.scope,
            normalisationRunId: exported.run.id,
            normalisationVersion: exported.run.version,
            stage: exported.run.stage,
            totalCandidates: exported.items.length,
            expectedCandidates: exported.run.expectedCandidates ?? exported.items.length,
            answerKeyVersions: (exported.run.answerKeyVersions ?? null) as Prisma.InputJsonValue,
            completenessVerified: exported.run.completenessVerified ?? true,
            overallMean: exported.run.overallMean,
            overallStdDev: exported.run.overallStdDev,
            status: 'STAGED',
          },
        });

        if (exported.items.length > 0) {
          await tx.candidateResultRecord.createMany({
            data: exported.items.map((item) => ({
              id: randomUUID(),
              publicationRunId: pubId,
              scope: exported.run.scope,
              rollNumber: item.rollNumber,
              applicationId: item.applicationId,
              candidateId: item.candidateId,
              candidateDob: item.candidateDob,
              shiftCode: item.shiftCode,
              rawMarks: item.rawMarks,
              wrongCount: item.wrongCount,
              normalisedMarks: item.normalisedMarks,
              meritRank: item.meritRank,
              answerKeyId: item.answerKeyId,
              keyVersion: item.keyVersion,
              s3Bucket: item.s3Bucket,
              s3Key: item.s3Key,
              imageSha256: item.imageSha256,
              scoreDiff: item.scoreDiff as Prisma.InputJsonValue,
            })),
            skipDuplicates: true,
          });
        }
      }

      await tx.processedEvent.create({
        data: {
          eventId: params.eventId,
          consumerName: 'result-projection-consumer',
        },
      });
    });

    this.logger.info(
      {
        scope: exported.run.scope,
        normalisationRunId: exported.run.id,
        normalisationVersion: exported.run.version,
        stage: exported.run.stage,
      },
      'Staged normalised scoring run in result_db (unpublished until release gate)',
    );
    return { outcome: 'STAGED' as const };
  }

  async publishResultRun(
    params: {
      scope?: string;
      normalisationRunId?: string;
      publishAt?: string;
      expectedCohortCount?: number;
    },
    correlationId: string,
  ) {
    const scope = (params.scope ?? 'GLOBAL').trim().toUpperCase();
    const now = await this.clock.now();
    const targetPublishAt = params.publishAt ? new Date(params.publishAt) : now;

    const run = params.normalisationRunId
      ? await this.prisma.resultPublicationRun.findUnique({
          where: { normalisationRunId: params.normalisationRunId },
        })
      : await this.prisma.resultPublicationRun.findFirst({
          where: { scope },
          orderBy: { normalisationVersion: 'desc' },
        });

    if (!run) {
      throw new ResultDomainError(404, `No staged result run found for scope ${scope}`);
    }

    if (run.stage !== 'REVISED') {
      throw new ResultDomainError(
        409,
        `Cannot publish results against ${run.stage} answer key; final REVISED key required`,
        { scope: run.scope, stage: run.stage, normalisationVersion: run.normalisationVersion },
      );
    }

    if (!run.completenessVerified || run.totalCandidates <= 0) {
      throw new ResultDomainError(
        409,
        `Publication completeness check failed for scope ${run.scope} (candidates=${run.totalCandidates}, verified=${String(run.completenessVerified)})`,
        { scope: run.scope, totalCandidates: run.totalCandidates, expectedCandidates: run.expectedCandidates },
      );
    }

    if (run.expectedCandidates > 0 && run.totalCandidates !== run.expectedCandidates) {
      throw new ResultDomainError(
        409,
        `Cohort completeness mismatch: staged ${run.totalCandidates} of ${run.expectedCandidates} expected candidates`,
        { totalCandidates: run.totalCandidates, expectedCandidates: run.expectedCandidates },
      );
    }

    if (
      params.expectedCohortCount !== undefined &&
      run.totalCandidates !== params.expectedCohortCount
    ) {
      throw new ResultDomainError(
        409,
        `Expected cohort size ${params.expectedCohortCount}, got ${run.totalCandidates}`,
        { totalCandidates: run.totalCandidates, expectedCohortCount: params.expectedCohortCount },
      );
    }

    const isLiveNow = targetPublishAt.getTime() <= now.getTime();
    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.resultPublicationRun.update({
        where: { id: run.id },
        data: {
          publishAt: targetPublishAt,
          status: isLiveNow ? 'PUBLISHED' : 'SCHEDULED',
          publishedAt: isLiveNow ? now : null,
        },
      });

      if (isLiveNow && run.status !== 'PUBLISHED') {
        await this.enqueuePublishedOutbox(tx, saved, now, correlationId);
      }

      return saved;
    });

    await this.cache?.del(`res:pub:${scope}:active`).catch(() => undefined);
    await this.cache?.del(`res:merit:${updated.id}`).catch(() => undefined);
    return updated;
  }

  private async enqueuePublishedOutbox(
    tx: Prisma.TransactionClient,
    run: {
      id: string;
      scope: string;
      normalisationRunId: string;
      normalisationVersion: number;
      totalCandidates: number;
    },
    occurredAt: Date,
    correlationId: string,
  ) {
    const envelope = createEventEnvelope({
      eventType: EVENT_TYPES.RESULT_PUBLISHED,
      schemaVersion: 1,
      correlationId,
      occurredAt,
      producer: 'result-service',
      aggregateId: run.id,
      payload: {
        publicationRunId: run.id,
        scope: run.scope,
        normalisationRunId: run.normalisationRunId,
        normalisationVersion: run.normalisationVersion,
        totalCandidates: run.totalCandidates,
        publishedAt: occurredAt.toISOString(),
      },
    });
    await tx.outboxEvent.create({
      data: {
        id: envelope.eventId,
        aggregateId: run.id,
        eventType: envelope.eventType,
        schemaVersion: envelope.schemaVersion,
        routingKey: EVENT_TYPES.RESULT_PUBLISHED,
        payload: envelope as unknown as Prisma.InputJsonValue,
        status: 'PENDING',
      },
    });
  }

  async publishDueScheduledRuns(correlationId = 'scheduled-publication-sweep') {
    const now = await this.clock.now();
    const dueRuns = await this.prisma.resultPublicationRun.findMany({
      where: {
        status: 'SCHEDULED',
        publishAt: { lte: now },
      },
    });
    const promoted: string[] = [];
    for (const run of dueRuns) {
      const activated = await this.prisma.$transaction(async (tx) => {
        const res = await tx.resultPublicationRun.updateMany({
          where: { id: run.id, status: 'SCHEDULED' },
          data: { status: 'PUBLISHED', publishedAt: now },
        });
        if (res.count === 0) return false;
        await this.enqueuePublishedOutbox(tx, run, now, correlationId);
        return true;
      });
      if (activated) {
        promoted.push(run.id);
        await this.cache?.del(`res:pub:${run.scope}:active`).catch(() => undefined);
        await this.cache?.del(`res:merit:${run.id}`).catch(() => undefined);
      }
    }
    return promoted;
  }

  private async resolveActivePublishedRun(scope: string) {
    const now = await this.clock.now();
    const cacheKey = `res:pub:${scope}:active`;
    if (this.cache) {
      const cachedRaw = await this.cache.get(cacheKey).catch(() => null);
      if (cachedRaw) {
        try {
          const parsed = JSON.parse(cachedRaw) as {
            id: string;
            scope: string;
            normalisationRunId: string;
            normalisationVersion: number;
            overallMean: number;
            overallStdDev: number;
            publishAt: string | null;
            publishedAt: string | null;
          };
          const gateMs = parsed.publishAt
            ? new Date(parsed.publishAt).getTime()
            : parsed.publishedAt
              ? new Date(parsed.publishedAt).getTime()
              : Number.POSITIVE_INFINITY;
          if (gateMs <= now.getTime()) {
            return {
              ...parsed,
              publishAt: parsed.publishAt ? new Date(parsed.publishAt) : null,
              publishedAt: parsed.publishedAt ? new Date(parsed.publishedAt) : null,
            };
          }
        } catch {
          // ignore malformed cache entry
        }
      }
    }

    const candidateRuns = await this.prisma.resultPublicationRun.findMany({
      where: {
        scope,
        status: { in: ['PUBLISHED', 'SCHEDULED'] },
        OR: [{ status: 'PUBLISHED' }, { publishAt: { lte: now } }],
      },
      orderBy: { normalisationVersion: 'desc' },
      take: 1,
    });
    let run = candidateRuns[0];
    if (!run) return null;
    if (run.publishAt && run.publishAt.getTime() > now.getTime()) {
      return null;
    }

    if (run.status === 'SCHEDULED') {
      await this.publishDueScheduledRuns('scheduled-read-activation');
      const reloaded = await this.prisma.resultPublicationRun.findUnique({ where: { id: run.id } });
      if (reloaded) run = reloaded;
    }

    if (this.cache) {
      await this.cache
        .set(
          cacheKey,
          JSON.stringify({
            id: run.id,
            scope: run.scope,
            normalisationRunId: run.normalisationRunId,
            normalisationVersion: run.normalisationVersion,
            overallMean: run.overallMean,
            overallStdDev: run.overallStdDev,
            publishAt: run.publishAt ? run.publishAt.toISOString() : null,
            publishedAt: run.publishedAt ? run.publishedAt.toISOString() : null,
          }),
          { EX: 300 },
        )
        .catch(() => undefined);
    }

    return run;
  }

  async getCandidateResultByRoll(
    rollNumber: string,
    requestingCandidateId: string | undefined,
    bypassCandidateCheck: boolean,
  ) {
    const scopeCacheKey = `res:roll-scope:${rollNumber}`;
    let scope = this.cache ? await this.cache.get(scopeCacheKey).catch(() => null) : null;
    if (!scope) {
      const latestRecord = await this.prisma.candidateResultRecord.findFirst({
        where: { rollNumber },
        orderBy: { keyVersion: 'desc' },
        select: { scope: true },
      });
      if (!latestRecord) {
        throw new ResultDomainError(404, 'No result record found for rollNumber');
      }
      scope = latestRecord.scope;
      if (this.cache) {
        await this.cache.set(scopeCacheKey, scope, { EX: 300 }).catch(() => undefined);
      }
    }

    const publishedRun = await this.resolveActivePublishedRun(scope);
    if (!publishedRun) {
      throw new ResultDomainError(403, 'Results have not been published yet');
    }

    const rollCacheKey = `res:roll:${publishedRun.id}:${rollNumber}`;
    let record: {
      rollNumber: string;
      candidateId: string | null;
      shiftCode: string;
      meritRank: number;
      rawMarks: number;
      normalisedMarks: number;
      wrongCount: number;
      s3Bucket: string;
      s3Key: string;
      imageSha256: string;
      answerKeyId: string;
      keyVersion: number;
      scoreDiff: unknown;
    } | null = null;

    if (this.cache) {
      const cached = await this.cache.get(rollCacheKey).catch(() => null);
      if (cached) {
        try {
          record = JSON.parse(cached) as typeof record;
        } catch {
          record = null;
        }
      }
    }

    if (!record) {
      record = await this.prisma.candidateResultRecord.findUnique({
        where: {
          publicationRunId_rollNumber: {
            publicationRunId: publishedRun.id,
            rollNumber,
          },
        },
      });
      if (record && this.cache) {
        await this.cache.set(rollCacheKey, JSON.stringify(record), { EX: 300 }).catch(() => undefined);
      }
    }

    if (!record) {
      throw new ResultDomainError(404, 'Candidate result not present in published run');
    }

    if (!bypassCandidateCheck && record.candidateId && requestingCandidateId !== record.candidateId) {
      throw new ResultDomainError(403, 'Cannot access another candidate result');
    }

    return {
      published: true,
      publicationRunId: publishedRun.id,
      publishedAt: publishedRun.publishedAt ?? publishedRun.publishAt,
      normalisationVersion: publishedRun.normalisationVersion,
      scope: publishedRun.scope,
      rollNumber: record.rollNumber,
      shiftCode: record.shiftCode,
      meritRank: record.meritRank,
      rawMarks: record.rawMarks,
      normalisedMarks: record.normalisedMarks,
      wrongCount: record.wrongCount,
      provenance: {
        s3Bucket: record.s3Bucket,
        s3Key: record.s3Key,
        imageSha256: record.imageSha256,
        answerKeyId: record.answerKeyId,
        keyVersion: record.keyVersion,
        normalisationRunId: publishedRun.normalisationRunId,
        normalisationVersion: publishedRun.normalisationVersion,
      },
      scoreDiff: record.scoreDiff,
    };
  }

  async getPublishedMerit(rawScope?: string) {
    const scope = (rawScope ?? 'GLOBAL').trim().toUpperCase();
    const publishedRun = await this.resolveActivePublishedRun(scope);
    if (!publishedRun) {
      throw new ResultDomainError(403, 'Results have not been published yet for this scope');
    }

    const meritCacheKey = `res:merit:${publishedRun.id}`;
    if (this.cache) {
      const cached = await this.cache.get(meritCacheKey).catch(() => null);
      if (cached) {
        try {
          return JSON.parse(cached) as Record<string, unknown>;
        } catch {
          // fallback to DB
        }
      }
    }

    const rows = await this.prisma.candidateResultRecord.findMany({
      where: { publicationRunId: publishedRun.id },
      orderBy: { meritRank: 'asc' },
      select: {
        meritRank: true,
        rollNumber: true,
        shiftCode: true,
        rawMarks: true,
        normalisedMarks: true,
        wrongCount: true,
        keyVersion: true,
      },
    });

    const payload = {
      published: true,
      publicationRunId: publishedRun.id,
      publishedAt: publishedRun.publishedAt ?? publishedRun.publishAt,
      scope: publishedRun.scope,
      normalisationVersion: publishedRun.normalisationVersion,
      overallMean: publishedRun.overallMean,
      overallStdDev: publishedRun.overallStdDev,
      items: rows,
    };

    if (this.cache) {
      await this.cache.set(meritCacheKey, JSON.stringify(payload), { EX: 300 }).catch(() => undefined);
    }

    return payload;
  }

  async listPublications(rawScope?: string) {
    return this.prisma.resultPublicationRun.findMany({
      where: rawScope ? { scope: rawScope.trim().toUpperCase() } : undefined,
      orderBy: [{ scope: 'asc' }, { normalisationVersion: 'desc' }],
    });
  }

  async getPublicationRecipients(publicationRunId: string) {
    const run = await this.prisma.resultPublicationRun.findUnique({
      where: { id: publicationRunId },
    });
    if (!run) {
      throw new ResultDomainError(404, `Publication run ${publicationRunId} not found`);
    }
    const rows = await this.prisma.candidateResultRecord.findMany({
      where: { publicationRunId },
      orderBy: { meritRank: 'asc' },
      select: {
        candidateId: true,
        rollNumber: true,
        shiftCode: true,
        meritRank: true,
        normalisedMarks: true,
      },
    });
    return {
      publicationRunId: run.id,
      scope: run.scope,
      normalisationVersion: run.normalisationVersion,
      totalCandidates: rows.length,
      recipients: rows,
    };
  }
}
