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
      headers['x-test-control-token'] = this.internalToken;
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

export class ResultProjectionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly exporter: EvaluationExporter,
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

    const isLiveNow = targetPublishAt.getTime() <= now.getTime();
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.resultPublicationRun.update({
        where: { id: run.id },
        data: {
          publishAt: targetPublishAt,
          status: isLiveNow ? 'PUBLISHED' : 'STAGED',
          publishedAt: isLiveNow ? now : null,
        },
      });

      if (isLiveNow) {
        const envelope = createEventEnvelope({
          eventType: EVENT_TYPES.RESULT_PUBLISHED,
          schemaVersion: 1,
          correlationId,
          occurredAt: now,
          producer: 'result-service',
          aggregateId: updated.id,
          payload: {
            publicationRunId: updated.id,
            scope: updated.scope,
            normalisationRunId: updated.normalisationRunId,
            normalisationVersion: updated.normalisationVersion,
            totalCandidates: updated.totalCandidates,
            publishedAt: now.toISOString(),
          },
        });
        await tx.outboxEvent.create({
          data: {
            id: envelope.eventId,
            aggregateId: updated.id,
            eventType: envelope.eventType,
            schemaVersion: envelope.schemaVersion,
            routingKey: EVENT_TYPES.RESULT_PUBLISHED,
            payload: envelope as unknown as Prisma.InputJsonValue,
            status: 'PENDING',
          },
        });
      }

      return updated;
    });
  }

  private async resolveActivePublishedRun(scope: string) {
    const now = await this.clock.now();
    const candidateRuns = await this.prisma.resultPublicationRun.findMany({
      where: {
        scope,
        OR: [{ status: 'PUBLISHED' }, { publishAt: { lte: now } }],
      },
      orderBy: { normalisationVersion: 'desc' },
      take: 1,
    });
    const run = candidateRuns[0];
    if (!run) return null;
    if (run.publishAt && run.publishAt.getTime() > now.getTime()) {
      return null;
    }
    return run;
  }

  async getCandidateResultByRoll(
    rollNumber: string,
    requestingCandidateId: string | undefined,
    bypassCandidateCheck: boolean,
  ) {
    const latestRecord = await this.prisma.candidateResultRecord.findFirst({
      where: { rollNumber },
      orderBy: { keyVersion: 'desc' },
    });
    if (!latestRecord) {
      throw new ResultDomainError(404, 'No result record found for rollNumber');
    }

    const publishedRun = await this.resolveActivePublishedRun(latestRecord.scope);
    if (!publishedRun) {
      throw new ResultDomainError(403, 'Results have not been published yet');
    }

    const record = await this.prisma.candidateResultRecord.findUnique({
      where: {
        publicationRunId_rollNumber: {
          publicationRunId: publishedRun.id,
          rollNumber,
        },
      },
    });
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

    return {
      published: true,
      publicationRunId: publishedRun.id,
      scope: publishedRun.scope,
      normalisationVersion: publishedRun.normalisationVersion,
      overallMean: publishedRun.overallMean,
      overallStdDev: publishedRun.overallStdDev,
      items: rows,
    };
  }

  async listPublications(rawScope?: string) {
    return this.prisma.resultPublicationRun.findMany({
      where: rawScope ? { scope: rawScope.trim().toUpperCase() } : undefined,
      orderBy: [{ scope: 'asc' }, { normalisationVersion: 'desc' }],
    });
  }
}
