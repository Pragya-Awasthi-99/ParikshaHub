import { randomUUID } from 'node:crypto';
import {
  createEventEnvelope,
  EVENT_TYPES,
  OBJECTION_FEE_INR,
  type Clock,
  type Logger,
  type ObjectionPaidPayload,
  type ObjectionRefundedPayload,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';
import { EvalDomainError } from './ingestion-service';
import type { ScoringAndNormalisationService } from './scoring-service';

type AnswerOption = 'A' | 'B' | 'C' | 'D';

export interface SubmitObjectionInput {
  answerKeyId?: string;
  scope?: string;
  shiftCode?: string;
  candidateId: string;
  rollNumber: string;
  questionNo: number;
  proposedAnswer: AnswerOption;
  rationale: string;
}

export class ObjectionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  async submitObjection(input: SubmitObjectionInput) {
    if (!Number.isInteger(input.questionNo) || input.questionNo < 1 || input.questionNo > 150) {
      throw new EvalDomainError(400, `questionNo must be between 1 and 150`);
    }
    const cleanScope = (input.scope ?? 'GLOBAL').trim().toUpperCase();
    const cleanShift = (input.shiftCode ?? 'SHIFT_1').trim().toUpperCase();

    const answerKey = input.answerKeyId
      ? await this.prisma.answerKey.findUnique({ where: { id: input.answerKeyId } })
      : await this.prisma.answerKey.findFirst({
          where: { scope: cleanScope, shiftCode: cleanShift },
          orderBy: { version: 'desc' },
        });

    if (!answerKey) {
      throw new EvalDomainError(
        404,
        `Answer key not found for objection (${input.answerKeyId ?? `${cleanScope}/${cleanShift}`})`,
      );
    }

    const existing = await this.prisma.answerKeyObjection.findUnique({
      where: {
        answerKeyId_questionNo_candidateId: {
          answerKeyId: answerKey.id,
          questionNo: input.questionNo,
          candidateId: input.candidateId,
        },
      },
    });

    if (existing) {
      if (existing.paymentStatus !== 'UNPAID') {
        throw new EvalDomainError(
          409,
          `Candidate already submitted a paid objection for Q${input.questionNo} on answer key v${answerKey.version}`,
        );
      }
      return { objection: existing, deduplicated: true };
    }

    const objection = await this.prisma.answerKeyObjection.create({
      data: {
        id: randomUUID(),
        answerKeyId: answerKey.id,
        scope: answerKey.scope,
        shiftCode: answerKey.shiftCode,
        candidateId: input.candidateId,
        rollNumber: input.rollNumber.trim().toUpperCase(),
        questionNo: input.questionNo,
        proposedAnswer: input.proposedAnswer,
        rationale: input.rationale.trim(),
        status: 'PAYMENT_PENDING',
        paymentStatus: 'UNPAID',
        feeInr: OBJECTION_FEE_INR,
      },
    });

    return { objection, deduplicated: false };
  }

  async markObjectionPaid(params: { eventId: string; payload: ObjectionPaidPayload }) {
    const consumerName = 'evaluation-objection-paid-consumer';
    return this.prisma.$transaction(async (tx) => {
      const seen = await tx.processedEvent.findUnique({
        where: { eventId_consumerName: { eventId: params.eventId, consumerName } },
      });
      if (seen) {
        return { outcome: 'DUPLICATE_EVENT' as const };
      }

      await tx.processedEvent.createMany({
        data: [{ eventId: params.eventId, consumerName }],
        skipDuplicates: true,
      });

      const obj = await tx.answerKeyObjection.findUnique({
        where: { id: params.payload.objectionId },
      });
      if (!obj) {
        this.logger.warn(
          { objectionId: params.payload.objectionId },
          'OBJECTION_PAID event received for unknown objectionId',
        );
        return { outcome: 'NOT_FOUND' as const };
      }

      const updated = await tx.answerKeyObjection.update({
        where: { id: obj.id },
        data: {
          paymentStatus: obj.paymentStatus === 'REFUNDED' ? 'REFUNDED' : 'PAID',
          status: obj.status === 'PAYMENT_PENDING' ? 'SUBMITTED' : obj.status,
        },
      });
      return { outcome: 'PAID' as const, objection: updated };
    });
  }

  async markObjectionRefunded(params: { eventId: string; payload: ObjectionRefundedPayload }) {
    const consumerName = 'evaluation-objection-refunded-consumer';
    return this.prisma.$transaction(async (tx) => {
      const seen = await tx.processedEvent.findUnique({
        where: { eventId_consumerName: { eventId: params.eventId, consumerName } },
      });
      if (seen) {
        return { outcome: 'DUPLICATE_EVENT' as const };
      }
      await tx.processedEvent.createMany({
        data: [{ eventId: params.eventId, consumerName }],
        skipDuplicates: true,
      });

      const obj = await tx.answerKeyObjection.findUnique({
        where: { id: params.payload.objectionId },
      });
      if (!obj) {
        return { outcome: 'NOT_FOUND' as const };
      }

      const updated = await tx.answerKeyObjection.update({
        where: { id: obj.id },
        data: {
          paymentStatus: 'REFUNDED',
          refundGatewayId: params.payload.gatewayRefundId,
          refundedAt: new Date(params.payload.refundedAt),
        },
      });
      return { outcome: 'REFUNDED' as const, objection: updated };
    });
  }

  async listObjections(params: {
    scope?: string;
    shiftCode?: string;
    status?: string;
    candidateId?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(params.page ?? 1, 1);
    const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
    const where: Prisma.AnswerKeyObjectionWhereInput = {
      ...(params.scope ? { scope: params.scope.trim().toUpperCase() } : {}),
      ...(params.shiftCode ? { shiftCode: params.shiftCode.trim().toUpperCase() } : {}),
      ...(params.status ? { status: params.status.trim().toUpperCase() } : {}),
      ...(params.candidateId ? { candidateId: params.candidateId } : {}),
    };

    const [items, totalCount] = await Promise.all([
      this.prisma.answerKeyObjection.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          answerKey: { select: { version: true, stage: true, scope: true, shiftCode: true } },
        },
      }),
      this.prisma.answerKeyObjection.count({ where }),
    ]);

    return {
      count: items.length,
      totalCount,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalCount / limit)),
      items,
    };
  }

  async resolveObjection(input: {
    objectionId: string;
    decision: 'UPHELD' | 'REJECTED';
    resolutionNote: string;
    resolvedBy: string;
    correlationId: string;
  }) {
    const now = await this.clock.now();
    return this.prisma.$transaction(async (tx) => {
      const obj = await tx.answerKeyObjection.findUnique({
        where: { id: input.objectionId },
      });
      if (!obj) {
        throw new EvalDomainError(404, `Objection ${input.objectionId} not found`);
      }
      if (obj.paymentStatus === 'UNPAID') {
        throw new EvalDomainError(
          409,
          `Objection ${input.objectionId} cannot be resolved before ₹${OBJECTION_FEE_INR} fee payment is captured`,
        );
      }
      if (obj.status !== 'SUBMITTED') {
        if (obj.status === input.decision) {
          return { objection: obj, deduplicated: true };
        }
        throw new EvalDomainError(
          409,
          `Objection ${input.objectionId} is already in status ${obj.status}`,
        );
      }

      const updated = await tx.answerKeyObjection.update({
        where: { id: obj.id },
        data: {
          status: input.decision,
          resolvedBy: input.resolvedBy,
          resolutionNote: input.resolutionNote.trim(),
          resolvedAt: now,
        },
      });

      if (input.decision === 'UPHELD') {
        const envelope = createEventEnvelope({
          eventType: EVENT_TYPES.OBJECTION_UPHELD,
          schemaVersion: 1,
          correlationId: input.correlationId,
          occurredAt: now,
          producer: 'evaluation-service',
          aggregateId: obj.id,
          payload: {
            objectionId: obj.id,
            candidateId: obj.candidateId,
            answerKeyId: obj.answerKeyId,
            scope: obj.scope,
            shiftCode: obj.shiftCode,
            questionNo: obj.questionNo,
            proposedAnswer: obj.proposedAnswer,
            resolvedBy: input.resolvedBy,
            resolvedAt: now.toISOString(),
          },
        });
        await tx.outboxEvent.create({
          data: {
            id: envelope.eventId,
            aggregateId: obj.id,
            eventType: envelope.eventType,
            schemaVersion: envelope.schemaVersion,
            routingKey: EVENT_TYPES.OBJECTION_UPHELD,
            payload: envelope as unknown as Prisma.InputJsonValue,
            status: 'PENDING',
          },
        });
      }

      return { objection: updated, deduplicated: false };
    });
  }

  async reviseAnswerKeyFromUpheld(input: {
    scope: string;
    shiftCode: string;
    revisionReason: string;
    correlationId: string;
    scoringService: ScoringAndNormalisationService;
    chunkSize?: number;
    chunkDelayMs?: number;
  }) {
    const scope = input.scope.trim().toUpperCase();
    const shiftCode = input.shiftCode.trim().toUpperCase();
    const upheld = await this.prisma.answerKeyObjection.findMany({
      where: { scope, shiftCode, status: 'UPHELD' },
      orderBy: { resolvedAt: 'asc' },
    });
    if (upheld.length === 0) {
      throw new EvalDomainError(
        409,
        `No unapplied UPHELD objections found for ${scope}/${shiftCode}`,
      );
    }

    const changeByQuestion = new Map<number, AnswerOption[]>();
    for (const obj of upheld) {
      const opt = obj.proposedAnswer as AnswerOption;
      changeByQuestion.set(obj.questionNo, [opt]);
    }
    const changes = Array.from(changeByQuestion.entries()).map(([questionNo, correctOptions]) => ({
      questionNo,
      correctOptions,
    }));

    const revised = await input.scoringService.reviseAnswerKey(
      {
        scope,
        shiftCode,
        revisionReason: input.revisionReason,
        changes,
        chunkSize: input.chunkSize,
        chunkDelayMs: input.chunkDelayMs,
      },
      input.correlationId,
    );

    await this.prisma.answerKeyObjection.updateMany({
      where: { id: { in: upheld.map((u) => u.id) } },
      data: {
        status: 'APPLIED_TO_KEY',
        appliedAnswerKeyId: revised.answerKey.id,
      },
    });

    return {
      appliedObjectionCount: upheld.length,
      appliedObjectionIds: upheld.map((u) => u.id),
      changedQuestions: changes.map((c) => c.questionNo),
      answerKey: revised.answerKey,
      scoringJob: revised.scoringJob,
    };
  }

  async bulkSeedObjections(input: {
    scope: string;
    shiftCode: string;
    answerKeyId: string;
    count: number;
    seed?: number;
    paid?: boolean;
  }) {
    const scope = input.scope.trim().toUpperCase();
    const shiftCode = input.shiftCode.trim().toUpperCase();
    const key = await this.prisma.answerKey.findUnique({ where: { id: input.answerKeyId } });
    if (!key) {
      throw new EvalDomainError(404, `AnswerKey ${input.answerKeyId} not found`);
    }

    const batchSize = 2000;
    let inserted = 0;
    const options: AnswerOption[] = ['A', 'B', 'C', 'D'];
    for (let offset = 0; offset < input.count; offset += batchSize) {
      const take = Math.min(batchSize, input.count - offset);
      const rows: Prisma.AnswerKeyObjectionCreateManyInput[] = [];
      for (let i = 0; i < take; i++) {
        const idx = offset + i;
        rows.push({
          id: randomUUID(),
          answerKeyId: key.id,
          scope,
          shiftCode,
          candidateId: randomUUID(),
          rollNumber: `${scope}-OBJ-${String(idx + 1).padStart(6, '0')}`,
          questionNo: (idx % 150) + 1,
          proposedAnswer: options[(idx + (input.seed ?? 0)) % 4]!,
          rationale: `Scale benchmark objection #${idx + 1}`,
          status: input.paid === false ? 'PAYMENT_PENDING' : 'SUBMITTED',
          paymentStatus: input.paid === false ? 'UNPAID' : 'PAID',
          feeInr: OBJECTION_FEE_INR,
        });
      }
      const res = await this.prisma.answerKeyObjection.createMany({
        data: rows,
        skipDuplicates: true,
      });
      inserted += res.count;
    }

    return { inserted, scope, shiftCode, answerKeyId: key.id };
  }
}
