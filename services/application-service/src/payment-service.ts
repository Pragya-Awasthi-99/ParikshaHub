import { randomUUID } from 'node:crypto';
import {
  createEventEnvelope,
  EVENT_TYPES,
  EXAM_FEE_INR,
  OBJECTION_FEE_INR,
  type Clock,
  type Logger,
  type ObjectionUpheldPayload,
  WAIVER_ELIGIBLE_CATEGORIES,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';
import type { PaymentGatewayClient } from './gateway';
import { sanitizeCandidate } from './auth-service';

export class DomainError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface RegisterCandidateInput {
  email: string;
  phone: string;
  fullName: string;
  dob: string;
  category: 'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD';
  isPwd?: boolean;
  requiresGroundFloor?: boolean;
  requiresScribe?: boolean;
}

export interface SubmitApplicationInput {
  candidateId: string;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
}

export interface UpdateCandidateProfileInput {
  fullName?: string;
  phone?: string;
  dob?: string;
  category?: 'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD';
  isPwd?: boolean;
  requiresGroundFloor?: boolean;
  requiresScribe?: boolean;
}

export interface ApplicationDraftData {
  step: number;
  districtPref1?: string;
  districtPref2?: string;
  districtPref3?: string;
}

export interface CallbackInput {
  deliveryId: string;
  merchantTxnRef: string;
  gatewayTxnId?: string;
  status: 'CAPTURED' | 'FAILED';
  amountInr: number;
  sentAt?: string;
}

export function isFeeWaiverEligible(category: string, isPwd = false): boolean {
  return isPwd || (WAIVER_ELIGIBLE_CATEGORIES as readonly string[]).includes(category);
}

function buildPaymentConfirmedOutboxData(params: {
  application: {
    id: string;
    applicationNumber: string;
    candidateId: string;
    districtPref1: string;
    districtPref2: string;
    districtPref3: string;
    submittedAt: Date;
  };
  candidate: {
    fullName: string;
    dob: Date;
    photoKey: string | null;
    requiresGroundFloor: boolean;
    requiresScribe: boolean;
  };
  paymentMode: 'GATEWAY' | 'WAIVER';
  amountPaidInr: number;
  paymentIntentId?: string;
  merchantTxnRef?: string;
  gatewayTxnId?: string;
  confirmedAt: Date;
  correlationId: string;
}) {
  const envelope = createEventEnvelope({
    eventType: EVENT_TYPES.APPLICATION_PAID,
    schemaVersion: 1,
    correlationId: params.correlationId,
    occurredAt: params.confirmedAt,
    producer: 'application-service',
    aggregateId: params.application.id,
    payload: {
      applicationId: params.application.id,
      applicationNumber: params.application.applicationNumber,
      candidateId: params.application.candidateId,
      fullName: params.candidate.fullName,
      dob: params.candidate.dob.toISOString().slice(0, 10),
      photoKey: params.candidate.photoKey,
      paymentMode: params.paymentMode,
      amountPaidInr: params.amountPaidInr,
      paymentIntentId: params.paymentIntentId,
      merchantTxnRef: params.merchantTxnRef,
      gatewayTxnId: params.gatewayTxnId,
      districtPrefs: [
        params.application.districtPref1,
        params.application.districtPref2,
        params.application.districtPref3,
      ],
      requiresGroundFloor: params.candidate.requiresGroundFloor,
      requiresScribe: params.candidate.requiresScribe,
      submittedAt: params.application.submittedAt.toISOString(),
      confirmedAt: params.confirmedAt.toISOString(),
    },
  });

  return {
    id: envelope.eventId,
    aggregateId: params.application.id,
    eventType: envelope.eventType,
    schemaVersion: envelope.schemaVersion,
    routingKey: EVENT_TYPES.APPLICATION_PAID,
    payload: envelope as unknown as Prisma.InputJsonValue,
    status: 'PENDING',
  };
}

export interface PhotoObjectStore {
  putPhoto(key: string, body: Buffer, contentType: string): Promise<void>;
  getPhoto(key: string): Promise<Buffer>;
}

export function detectImageMime(buffer: Buffer): 'image/png' | 'image/jpeg' | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  return null;
}

export class ApplicationPaymentService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly gateway: PaymentGatewayClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly callbackBaseUrl: string,
    private readonly photoStore?: PhotoObjectStore,
  ) {}

  async uploadCandidatePhoto(
    candidateId: string,
    imageBase64: string,
    correlationId: string,
  ) {
    if (!this.photoStore) {
      throw new DomainError(500, 'Photo object store is not configured');
    }
    const candidate = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new DomainError(404, 'Candidate not found');
    }

    const cleanB64 = imageBase64.replace(/^data:image\/\w+;base64,/, '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0 || buf.length > 2 * 1024 * 1024) {
      throw new DomainError(400, 'Photo must be a non-empty PNG or JPEG up to 2MB');
    }
    const mime = detectImageMime(buf);
    if (!mime) {
      throw new DomainError(400, 'Invalid image format; only PNG and JPEG are supported');
    }

    const ext = mime === 'image/png' ? 'png' : 'jpg';
    const photoKey = `candidates/${candidateId}/${randomUUID()}.${ext}`;
    await this.photoStore.putPhoto(photoKey, buf, mime);

    const now = await this.clock.now();
    const updated = await this.prisma.$transaction(async (tx) => {
      const cand = await tx.candidate.update({
        where: { id: candidateId },
        data: { photoKey },
      });

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.APPLICATION_PHOTO_UPDATED,
        schemaVersion: 1,
        correlationId,
        occurredAt: now,
        producer: 'application-service',
        aggregateId: candidateId,
        payload: {
          candidateId,
          photoKey,
          updatedAt: now.toISOString(),
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: candidateId,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.APPLICATION_PHOTO_UPDATED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return cand;
    });

    return {
      candidateId: updated.id,
      photoKey: updated.photoKey,
      contentType: mime,
    };
  }

  async getCandidatePhoto(candidateId: string): Promise<{ buffer: Buffer; contentType: string }> {
    if (!this.photoStore) {
      throw new DomainError(500, 'Photo object store is not configured');
    }
    const candidate = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { photoKey: true },
    });
    if (!candidate) {
      throw new DomainError(404, 'Candidate not found');
    }
    if (!candidate.photoKey) {
      throw new DomainError(404, 'Candidate has not uploaded a photo yet');
    }
    const buffer = await this.photoStore.getPhoto(candidate.photoKey);
    const contentType = candidate.photoKey.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
    return { buffer, contentType };
  }

  async registerCandidate(input: RegisterCandidateInput) {
    const effectiveIsPwd = Boolean(input.isPwd || input.category === 'PWD');
    if (input.requiresScribe && !effectiveIsPwd) {
      throw new DomainError(
        400,
        'Scribe accommodation requires Person with Benchmark Disability (PwD) eligibility',
      );
    }
    try {
      const candidate = await this.prisma.candidate.create({
        data: {
          email: input.email.toLowerCase().trim(),
          phone: input.phone.trim(),
          fullName: input.fullName.trim(),
          dob: new Date(input.dob),
          category: input.category,
          isPwd: effectiveIsPwd,
          requiresGroundFloor: input.requiresGroundFloor ?? false,
          requiresScribe: input.requiresScribe ?? false,
        },
      });
      return sanitizeCandidate(candidate);
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'P2002') {
        throw new DomainError(409, 'Candidate with this email is already registered');
      }
      throw err;
    }
  }

  async getCandidate(candidateId: string) {
    const candidate = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
      include: { application: true },
    });
    if (!candidate) {
      throw new DomainError(404, 'Candidate not found');
    }
    return sanitizeCandidate(candidate);
  }

  async updateCandidateProfile(candidateId: string, input: UpdateCandidateProfileInput) {
    const existing = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
      include: { application: true },
    });
    if (!existing) {
      throw new DomainError(404, 'Candidate not found');
    }
    if (existing.application) {
      throw new DomainError(
        409,
        'Profile category and eligibility details cannot be modified after application submission',
      );
    }

    const nextCategory = input.category ?? existing.category;
    const nextIsPwd =
      input.isPwd !== undefined
        ? Boolean(input.isPwd || nextCategory === 'PWD')
        : Boolean(existing.isPwd || nextCategory === 'PWD');
    const nextGroundFloor = input.requiresGroundFloor ?? existing.requiresGroundFloor;
    const nextRequiresScribe =
      input.requiresScribe !== undefined ? input.requiresScribe : existing.requiresScribe;
    const effectiveRequiresScribe = nextIsPwd ? nextRequiresScribe : false;

    if (input.requiresScribe && !nextIsPwd) {
      throw new DomainError(
        400,
        'Scribe accommodation requires Person with Benchmark Disability (PwD) eligibility',
      );
    }

    const updated = await this.prisma.candidate.update({
      where: { id: candidateId },
      data: {
        ...(input.fullName !== undefined ? { fullName: input.fullName.trim() } : {}),
        ...(input.phone !== undefined ? { phone: input.phone.trim() } : {}),
        ...(input.dob !== undefined ? { dob: new Date(input.dob) } : {}),
        category: nextCategory,
        isPwd: nextIsPwd,
        requiresGroundFloor: nextGroundFloor,
        requiresScribe: effectiveRequiresScribe,
      },
    });
    return sanitizeCandidate(updated);
  }

  private draftKey(candidateId: string): string {
    return `candidate_draft:${candidateId}`;
  }

  async getApplicationDraft(candidateId: string): Promise<ApplicationDraftData | null> {
    const row = await this.prisma.serviceMetadata.findUnique({
      where: { key: this.draftKey(candidateId) },
    });
    if (!row) return null;
    try {
      return JSON.parse(row.value) as ApplicationDraftData;
    } catch {
      return null;
    }
  }

  async saveApplicationDraft(
    candidateId: string,
    draft: ApplicationDraftData,
  ): Promise<ApplicationDraftData> {
    const normalized: ApplicationDraftData = {
      step: Math.max(1, Math.min(6, Math.trunc(draft.step))),
      ...(draft.districtPref1 ? { districtPref1: draft.districtPref1 } : {}),
      ...(draft.districtPref2 ? { districtPref2: draft.districtPref2 } : {}),
      ...(draft.districtPref3 ? { districtPref3: draft.districtPref3 } : {}),
    };
    const key = this.draftKey(candidateId);
    await this.prisma.serviceMetadata.upsert({
      where: { key },
      update: { value: JSON.stringify(normalized) },
      create: { key, value: JSON.stringify(normalized) },
    });
    return normalized;
  }

  async submitApplication(input: SubmitApplicationInput, correlationId: string) {
    const prefs = [input.districtPref1, input.districtPref2, input.districtPref3];
    if (new Set(prefs).size !== 3) {
      throw new DomainError(400, 'District preferences 1, 2, and 3 must be distinct');
    }

    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.candidate.findUnique({
        where: { id: input.candidateId },
      });
      if (!candidate) {
        throw new DomainError(404, 'Candidate not found');
      }

      const existing = await tx.application.findUnique({
        where: { candidateId: input.candidateId },
      });
      if (existing) {
        throw new DomainError(409, 'Candidate already has an application', {
          applicationId: existing.id,
        });
      }

      const waiver = isFeeWaiverEligible(candidate.category, candidate.isPwd);
      const feeAmountInr = waiver ? 0 : EXAM_FEE_INR;
      const applicationNumber = `PH2026-${randomUUID().slice(0, 8).toUpperCase()}`;

      const appRecord = await tx.application.create({
        data: {
          applicationNumber,
          candidateId: candidate.id,
          districtPref1: input.districtPref1,
          districtPref2: input.districtPref2,
          districtPref3: input.districtPref3,
          feeWaiverEligible: waiver,
          feeAmountInr,
          status: waiver ? 'CONFIRMED' : 'PAYMENT_PENDING',
          paymentMode: waiver ? 'WAIVER' : null,
          submittedAt: now,
          confirmedAt: waiver ? now : null,
        },
      });

      if (waiver) {
        await tx.outboxEvent.create({
          data: buildPaymentConfirmedOutboxData({
            application: appRecord,
            candidate,
            paymentMode: 'WAIVER',
            amountPaidInr: 0,
            confirmedAt: now,
            correlationId,
          }),
        });
      }

      await tx.serviceMetadata.deleteMany({
        where: { key: this.draftKey(candidate.id) },
      });

      return appRecord;
    });
  }

  async getApplication(applicationId: string) {
    const application = await this.prisma.application.findUnique({
      where: { id: applicationId },
      include: {
        candidate: true,
        paymentIntents: {
          orderBy: { createdAt: 'desc' },
          include: {
            callbacks: {
              orderBy: { receivedAt: 'asc' },
            },
          },
        },
      },
    });
    if (!application) {
      throw new DomainError(404, 'Application not found');
    }
    const outboxEvents = await this.prisma.outboxEvent.findMany({
      where: { aggregateId: applicationId },
      orderBy: { createdAt: 'asc' },
    });
    return { ...application, candidate: sanitizeCandidate(application.candidate), outboxEvents };
  }

  async initiatePayment(
    applicationId: string,
    idempotencyKey: string,
    correlationId: string,
  ) {
    if (!idempotencyKey || idempotencyKey.trim().length < 8) {
      throw new DomainError(400, 'Idempotency-Key header (min 8 chars) is required');
    }
    const cleanKey = idempotencyKey.trim();

    // Step 1: Atomically inspect or reserve a single active payment intent under row lock
    const prep = await this.prisma.$transaction(async (tx) => {
      const lockedApps = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
          fee_waiver_eligible: boolean;
          fee_amount_inr: number;
        }>
      >`
        SELECT id, status, fee_waiver_eligible, fee_amount_inr
        FROM applications
        WHERE id = ${applicationId}::uuid
        FOR UPDATE
      `;
      const appRow = lockedApps[0];
      if (!appRow) {
        throw new DomainError(404, 'Application not found');
      }
      if (appRow.fee_waiver_eligible || appRow.fee_amount_inr === 0) {
        throw new DomainError(400, 'Fee is waived for this application; no payment required');
      }

      // Check idempotency key first
      const byKey = await tx.paymentIntent.findUnique({
        where: { idempotencyKey: cleanKey },
      });
      if (byKey) {
        if (byKey.applicationId !== applicationId) {
          throw new DomainError(409, 'Idempotency-Key is already bound to another application');
        }
        return { kind: 'EXISTING' as const, intent: byKey };
      }

      // Check active, disputed, or already-captured intent for this application
      const activeIntent = await tx.paymentIntent.findFirst({
        where: {
          applicationId,
          status: { in: ['INITIATED', 'PENDING_GATEWAY', 'CAPTURED', 'DISPUTED'] },
        },
      });
      if (activeIntent) {
        return { kind: 'ACTIVE_CONFLICT' as const, intent: activeIntent };
      }

      const merchantTxnRef = `TXN-${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
      const created = await tx.paymentIntent.create({
        data: {
          applicationId,
          idempotencyKey: cleanKey,
          merchantTxnRef,
          amountInr: appRow.fee_amount_inr,
          status: 'PENDING_GATEWAY',
        },
      });
      return { kind: 'CREATED' as const, intent: created };
    });

    if (prep.kind === 'EXISTING') {
      if (prep.intent.status === 'PENDING_GATEWAY') {
        const reconciled = await this.reconcilePaymentIntent(prep.intent.id, correlationId);
        return {
          statusCode: reconciled.status === 'CAPTURED' ? 200 : 202,
          deduplicated: true,
          paymentIntent: reconciled,
        };
      }
      return {
        statusCode: 200,
        deduplicated: true,
        paymentIntent: prep.intent,
      };
    }

    if (prep.kind === 'ACTIVE_CONFLICT') {
      if (prep.intent.status === 'PENDING_GATEWAY') {
        const reconciled = await this.reconcilePaymentIntent(prep.intent.id, correlationId);
        return {
          statusCode: reconciled.status === 'CAPTURED' ? 200 : 202,
          deduplicated: true,
          message:
            'An active payment attempt is already pending verification; duplicate gateway charge blocked',
          paymentIntent: reconciled,
        };
      }
      throw new DomainError(409, 'Application fee has already been captured or is under audit', {
        paymentIntent: prep.intent,
      });
    }

    // Step 2: Call payment gateway outside DB transaction (intent already persisted as PENDING_GATEWAY)
    const outcome = await this.gateway.charge({
      merchantTxnRef: prep.intent.merchantTxnRef,
      applicationId,
      amountInr: prep.intent.amountInr,
      callbackUrl: `${this.callbackBaseUrl}/api/v1/payments/callback`,
    });

    if (outcome.kind === 'TIMEOUT') {
      const updated = await this.prisma.$transaction(async (tx) => {
        const current = await tx.paymentIntent.findUniqueOrThrow({
          where: { id: prep.intent.id },
        });
        if (current.status === 'CAPTURED') {
          return current;
        }
        return tx.paymentIntent.update({
          where: { id: prep.intent.id },
          data: { lastError: outcome.reason.slice(0, 300) },
        });
      });
      if (updated.status === 'CAPTURED') {
        return {
          statusCode: 200,
          deduplicated: true,
          paymentIntent: updated,
        };
      }
      this.logger.warn(
        { paymentIntentId: updated.id, merchantTxnRef: updated.merchantTxnRef, reason: outcome.reason },
        'Payment gateway timed out; holding intent in PENDING_GATEWAY without re-charging',
      );
      return {
        statusCode: 202,
        deduplicated: false,
        message: 'Gateway timed out; status verification pending. Do not issue another charge.',
        paymentIntent: updated,
      };
    }

    const now = await this.clock.now();
    const finalized = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM payment_intents WHERE id = ${prep.intent.id}::uuid FOR UPDATE
      `;
      const current = locked[0];
      if (!current || current.status === 'CAPTURED') {
        return tx.paymentIntent.findUniqueOrThrow({ where: { id: prep.intent.id } });
      }

      if (outcome.status === 'CAPTURED') {
        return this.markCapturedInTx(tx, {
          paymentIntentId: prep.intent.id,
          gatewayTxnId: outcome.gatewayTxnId,
          now,
          correlationId,
          via: 'SYNC_CHARGE',
        });
      }

      return tx.paymentIntent.update({
        where: { id: prep.intent.id },
        data: {
          status: 'FAILED',
          gatewayTxnId: outcome.gatewayTxnId,
          lastError: 'GATEWAY_DECLINED',
        },
      });
    });

    return {
      statusCode: finalized.status === 'CAPTURED' ? 200 : 402,
      deduplicated: false,
      paymentIntent: finalized,
    };
  }

  async processCallback(input: CallbackInput, correlationId: string) {
    const now = await this.clock.now();

    const txResult = await this.prisma.$transaction(async (tx) => {
      const existingDelivery = await tx.paymentCallbackLog.findUnique({
        where: { callbackDeliveryId: input.deliveryId },
      });
      if (existingDelivery) {
        const intent = await tx.paymentIntent.findUniqueOrThrow({
          where: { id: existingDelivery.paymentIntentId },
        });
        return {
          deduplicated: true,
          outcome: 'DEDUPLICATED',
          needsStatusReconciliation: false,
          paymentIntent: intent,
        };
      }

      const lockedIntents = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
          amount_inr: number;
          gateway_query_status: string | null;
        }>
      >`
        SELECT id, status, amount_inr, gateway_query_status
        FROM payment_intents
        WHERE merchant_txn_ref = ${input.merchantTxnRef}
        FOR UPDATE
      `;
      const intent = lockedIntents[0];
      if (!intent) {
        throw new DomainError(404, `Unknown merchantTxnRef: ${input.merchantTxnRef}`);
      }

      if (input.amountInr !== intent.amount_inr) {
        throw new DomainError(400, 'Callback amount does not match expected fee amount');
      }

      if (intent.status === 'CAPTURED') {
        await tx.paymentCallbackLog.create({
          data: {
            paymentIntentId: intent.id,
            callbackDeliveryId: input.deliveryId,
            gatewayTxnId: input.gatewayTxnId,
            reportedStatus: input.status,
            outcome: 'DEDUPLICATED',
            payload: input as unknown as Prisma.InputJsonValue,
            receivedAt: now,
          },
        });
        const current = await tx.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
        return {
          deduplicated: true,
          outcome: 'DEDUPLICATED',
          needsStatusReconciliation: false,
          paymentIntent: current,
        };
      }

      if (input.status === 'CAPTURED') {
        const conflictNote =
          intent.gateway_query_status === 'FAILED'
            ? 'CONFLICT_STATUS_FAILED_CALLBACK_CAPTURED'
            : undefined;
        const captured = await this.markCapturedInTx(tx, {
          paymentIntentId: intent.id,
          gatewayTxnId: input.gatewayTxnId,
          now,
          correlationId,
          via: 'CALLBACK',
          reconciliationNote: conflictNote,
        });
        await tx.paymentCallbackLog.create({
          data: {
            paymentIntentId: intent.id,
            callbackDeliveryId: input.deliveryId,
            gatewayTxnId: input.gatewayTxnId,
            reportedStatus: input.status,
            outcome: conflictNote ? 'CONFLICT_RECONCILED' : 'APPLIED',
            payload: input as unknown as Prisma.InputJsonValue,
            receivedAt: now,
          },
        });
        return {
          deduplicated: false,
          outcome: conflictNote ? 'CONFLICT_RECONCILED' : 'APPLIED',
          needsStatusReconciliation: false,
          paymentIntent: captured,
        };
      }

      // Callback says FAILED: never accept FAILED blindly; record & reconcile via gateway status query
      const updated = await tx.paymentIntent.update({
        where: { id: intent.id },
        data: {
          callbackStatus: 'FAILED',
          gatewayTxnId: input.gatewayTxnId ?? undefined,
        },
      });
      await tx.paymentCallbackLog.create({
        data: {
          paymentIntentId: intent.id,
          callbackDeliveryId: input.deliveryId,
          gatewayTxnId: input.gatewayTxnId,
          reportedStatus: input.status,
          outcome: 'PENDING_STATUS_VERIFICATION',
          payload: input as unknown as Prisma.InputJsonValue,
          receivedAt: now,
        },
      });

      return {
        deduplicated: false,
        outcome: 'PENDING_STATUS_VERIFICATION',
        needsStatusReconciliation: true,
        paymentIntent: updated,
      };
    });

    if (txResult.needsStatusReconciliation) {
      const reconciled = await this.reconcilePaymentIntent(
        txResult.paymentIntent.id,
        correlationId,
      );
      return {
        deduplicated: false,
        outcome:
          reconciled.status === 'CAPTURED' ? 'CONFLICT_RECONCILED' : 'CONFIRMED_FAILED',
        paymentIntent: reconciled,
      };
    }

    return {
      deduplicated: txResult.deduplicated,
      outcome: txResult.outcome,
      paymentIntent: txResult.paymentIntent,
    };
  }

  async reconcilePaymentIntent(paymentIntentId: string, correlationId: string) {
    const existing = await this.prisma.paymentIntent.findUnique({
      where: { id: paymentIntentId },
    });
    if (!existing) {
      throw new DomainError(404, 'PaymentIntent not found');
    }

    const gwStatus = await this.gateway.queryStatus(existing.merchantTxnRef);
    const now = await this.clock.now();

    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; status: string; callback_status: string | null }>
      >`
        SELECT id, status, callback_status
        FROM payment_intents
        WHERE id = ${paymentIntentId}::uuid
        FOR UPDATE
      `;
      const row = locked[0];
      if (!row) {
        throw new DomainError(404, 'PaymentIntent not found');
      }

      // Disagreement check: if already CAPTURED via callback, but status query says FAILED -> mark DISPUTED note (still prevent second capture!)
      if (row.status === 'CAPTURED') {
        if (gwStatus.status === 'FAILED') {
          return tx.paymentIntent.update({
            where: { id: paymentIntentId },
            data: {
              gatewayQueryStatus: gwStatus.status,
              reconciliationNote: 'CONFLICT_CALLBACK_CAPTURED_STATUS_FAILED_HELD',
            },
          });
        }
        return tx.paymentIntent.update({
          where: { id: paymentIntentId },
          data: { gatewayQueryStatus: gwStatus.status },
        });
      }

      if (gwStatus.status === 'CAPTURED') {
        const note =
          row.callback_status === 'FAILED'
            ? 'CONFLICT_CALLBACK_FAILED_STATUS_CAPTURED_RECONCILED'
            : 'RECONCILED_CAPTURED_BY_STATUS_QUERY';
        return this.markCapturedInTx(tx, {
          paymentIntentId,
          gatewayTxnId: gwStatus.gatewayTxnId,
          now,
          correlationId,
          via: 'STATUS_QUERY',
          reconciliationNote: note,
          gatewayQueryStatus: gwStatus.status,
        });
      }

      if (gwStatus.status === 'FAILED' && row.callback_status !== 'CAPTURED') {
        return tx.paymentIntent.update({
          where: { id: paymentIntentId },
          data: {
            status: 'FAILED',
            gatewayQueryStatus: gwStatus.status,
            reconciliationNote: 'CONFIRMED_FAILED_BY_STATUS_QUERY',
          },
        });
      }

      return tx.paymentIntent.update({
        where: { id: paymentIntentId },
        data: {
          gatewayQueryStatus: gwStatus.status,
          reconciliationNote: 'PENDING_GATEWAY_CONFIRMATION',
        },
      });
    });
  }

  private async markCapturedInTx(
    tx: Prisma.TransactionClient,
    params: {
      paymentIntentId: string;
      gatewayTxnId?: string;
      now: Date;
      correlationId: string;
      via: 'SYNC_CHARGE' | 'CALLBACK' | 'STATUS_QUERY';
      reconciliationNote?: string;
      gatewayQueryStatus?: string;
    },
  ) {
    const intent = await tx.paymentIntent.update({
      where: { id: params.paymentIntentId },
      data: {
        status: 'CAPTURED',
        gatewayTxnId: params.gatewayTxnId ?? undefined,
        callbackStatus: params.via === 'CALLBACK' ? 'CAPTURED' : undefined,
        gatewayQueryStatus: params.gatewayQueryStatus ?? undefined,
        reconciliationNote: params.reconciliationNote ?? undefined,
        capturedAt: params.now,
      },
    });

    const application = await tx.application.findUniqueOrThrow({
      where: { id: intent.applicationId },
      include: { candidate: true },
    });

    if (application.status !== 'CONFIRMED') {
      const updatedApp = await tx.application.update({
        where: { id: application.id },
        data: {
          status: 'CONFIRMED',
          paymentMode: 'GATEWAY',
          confirmedAt: params.now,
        },
      });

      await tx.outboxEvent.create({
        data: buildPaymentConfirmedOutboxData({
          application: updatedApp,
          candidate: application.candidate,
          paymentMode: 'GATEWAY',
          amountPaidInr: intent.amountInr,
          paymentIntentId: intent.id,
          merchantTxnRef: intent.merchantTxnRef,
          gatewayTxnId: intent.gatewayTxnId ?? undefined,
          confirmedAt: params.now,
          correlationId: params.correlationId,
        }),
      });
    }

    return intent;
  }

  private readonly nonSyntheticCandidateWhere: Prisma.CandidateWhereInput = {
    NOT: [
      { email: { endsWith: '@example.test' } },
      { email: { startsWith: 'cand.' } },
      { email: { startsWith: 'int-s' } },
      { email: { startsWith: 'waiver-' } },
      { email: { startsWith: 'scen' } },
      { email: { startsWith: 's1-' } },
      { email: { startsWith: 's2-' } },
      { email: { startsWith: 's3-' } },
      { email: { startsWith: 's4-' } },
      { email: { startsWith: 's5-' } },
      { email: { startsWith: 's7-' } },
    ],
  };

  async getDashboardSummary() {
    const portalAppWhere: Prisma.ApplicationWhereInput = {
      candidate: this.nonSyntheticCandidateWhere,
    };
    const [
      totalCandidates,
      portalCandidates,
      totalApplications,
      portalApplications,
      confirmedApplications,
      portalConfirmedApplications,
      paymentPendingApplications,
      portalPaymentPendingApplications,
      waiverApplications,
      pendingGatewayIntents,
      failedGatewayIntents,
    ] = await Promise.all([
      this.prisma.candidate.count(),
      this.prisma.candidate.count({ where: this.nonSyntheticCandidateWhere }),
      this.prisma.application.count(),
      this.prisma.application.count({ where: portalAppWhere }),
      this.prisma.application.count({ where: { status: 'CONFIRMED' } }),
      this.prisma.application.count({ where: { status: 'CONFIRMED', ...portalAppWhere } }),
      this.prisma.application.count({ where: { status: 'PAYMENT_PENDING' } }),
      this.prisma.application.count({ where: { status: 'PAYMENT_PENDING', ...portalAppWhere } }),
      this.prisma.application.count({ where: { feeWaiverEligible: true } }),
      this.prisma.paymentIntent.count({ where: { status: 'PENDING_GATEWAY' } }),
      this.prisma.paymentIntent.count({ where: { status: 'FAILED' } }),
    ]);

    return {
      totalCandidates,
      portalCandidates,
      syntheticCandidates: Math.max(totalCandidates - portalCandidates, 0),
      totalApplications,
      portalApplications,
      syntheticApplications: Math.max(totalApplications - portalApplications, 0),
      confirmedApplications,
      portalConfirmedApplications,
      syntheticConfirmedApplications: Math.max(confirmedApplications - portalConfirmedApplications, 0),
      paymentPendingApplications,
      portalPaymentPendingApplications,
      syntheticPaymentPendingApplications: Math.max(
        paymentPendingApplications - portalPaymentPendingApplications,
        0,
      ),
      waiverApplications,
      pendingGatewayIntents,
      failedGatewayIntents,
    };
  }

  async listPaymentLedger(params: { page?: number; limit?: number; search?: string }) {
    const page = Math.max(params.page ?? 1, 1);
    const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
    const cleanSearch = params.search?.trim();
    const where: Prisma.PaymentIntentWhereInput = cleanSearch
      ? {
          OR: [
            { merchantTxnRef: { contains: cleanSearch, mode: 'insensitive' } },
            { gatewayTxnId: { contains: cleanSearch, mode: 'insensitive' } },
            { status: { contains: cleanSearch, mode: 'insensitive' } },
            { application: { applicationNumber: { contains: cleanSearch, mode: 'insensitive' } } },
          ],
        }
      : {};

    const [items, totalCount] = await Promise.all([
      this.prisma.paymentIntent.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          application: {
            select: {
              applicationNumber: true,
              status: true,
              candidate: { select: { email: true, fullName: true } },
            },
          },
        },
      }),
      this.prisma.paymentIntent.count({ where }),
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

  async payObjectionFee(input: {
    objectionId: string;
    candidateId: string;
    idempotencyKey?: string;
    correlationId: string;
  }) {
    const cleanIdem = input.idempotencyKey?.trim() || `obj-pay-${input.objectionId}`;
    const candidate = await this.prisma.candidate.findUnique({
      where: { id: input.candidateId },
      include: { application: { select: { id: true } } },
    });
    if (!candidate) {
      throw new DomainError(404, `Candidate ${input.candidateId} not found`);
    }

    const existing = await this.prisma.objectionPayment.findFirst({
      where: {
        OR: [{ objectionId: input.objectionId }, { idempotencyKey: cleanIdem }],
      },
    });
    if (existing) {
      if (existing.objectionId !== input.objectionId) {
        throw new DomainError(
          409,
          `Idempotency key ${cleanIdem} already bound to another objection`,
        );
      }
      if (existing.status === 'CAPTURED' || existing.status === 'REFUNDED') {
        const refund = await this.prisma.objectionRefund.findUnique({
          where: { objectionId: input.objectionId },
        });
        return {
          payment: existing,
          refund,
          deduplicated: true,
        };
      }
    }

    const merchantTxnRef = `OBJ-${input.objectionId.replace(/-/g, '').slice(0, 18).toUpperCase()}`;
    if (!existing) {
      try {
        await this.prisma.objectionPayment.create({
          data: {
            id: randomUUID(),
            objectionId: input.objectionId,
            candidateId: input.candidateId,
            idempotencyKey: cleanIdem,
            merchantTxnRef,
            amountInr: OBJECTION_FEE_INR,
            status: 'PENDING',
          },
        });
      } catch {
        const raced = await this.prisma.objectionPayment.findUnique({
          where: { objectionId: input.objectionId },
        });
        if (raced && (raced.status === 'CAPTURED' || raced.status === 'REFUNDED')) {
          const refund = await this.prisma.objectionRefund.findUnique({
            where: { objectionId: input.objectionId },
          });
          return {
            payment: raced,
            refund,
            deduplicated: true,
          };
        }
      }
    }

    const outcome = await this.gateway.charge({
      merchantTxnRef,
      applicationId: candidate.application?.id ?? input.candidateId,
      amountInr: OBJECTION_FEE_INR,
      callbackUrl: `${this.callbackBaseUrl}/api/v1/payments/callback`,
    });

    let resolvedStatus: 'CAPTURED' | 'FAILED' | 'PENDING' = 'PENDING';
    let gatewayTxnId: string | undefined;

    if (outcome.kind === 'OK') {
      resolvedStatus = outcome.status;
      gatewayTxnId = outcome.gatewayTxnId;
    } else {
      const queried = await this.gateway.queryStatus(merchantTxnRef).catch(() => null);
      if (queried && queried.found && (queried.status === 'CAPTURED' || queried.status === 'FAILED')) {
        resolvedStatus = queried.status;
        gatewayTxnId = queried.gatewayTxnId;
      }
    }

    if (resolvedStatus !== 'CAPTURED') {
      const updated = await this.prisma.objectionPayment.update({
        where: { objectionId: input.objectionId },
        data: { status: resolvedStatus, gatewayTxnId: gatewayTxnId ?? null },
      });
      return {
        payment: updated,
        refund: null,
        deduplicated: false,
      };
    }

    const now = await this.clock.now();
    const resolvedGatewayTxnId =
      gatewayTxnId ?? `GW-OBJ-${input.objectionId.slice(0, 8).toUpperCase()}`;
    const result = await this.prisma.$transaction(async (tx) => {
      // Atomic conditional claim serializes concurrent requests via PostgreSQL row lock
      const claimed = await tx.objectionPayment.updateMany({
        where: {
          objectionId: input.objectionId,
          status: { notIn: ['CAPTURED', 'REFUNDED'] },
        },
        data: {
          status: 'CAPTURED',
          gatewayTxnId: resolvedGatewayTxnId,
          paidAt: now,
        },
      });

      const payment = await tx.objectionPayment.findUniqueOrThrow({
        where: { objectionId: input.objectionId },
      });

      if (claimed.count === 0) {
        const refund = await tx.objectionRefund.findUnique({
          where: { objectionId: input.objectionId },
        });
        return { payment, refund, deduplicated: true };
      }

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.OBJECTION_PAID,
        schemaVersion: 1,
        correlationId: input.correlationId,
        occurredAt: now,
        producer: 'application-service',
        aggregateId: input.objectionId,
        payload: {
          objectionPaymentId: payment.id,
          objectionId: payment.objectionId,
          candidateId: payment.candidateId,
          amountInr: OBJECTION_FEE_INR,
          merchantTxnRef: payment.merchantTxnRef,
          gatewayTxnId: payment.gatewayTxnId!,
          paidAt: now.toISOString(),
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: input.objectionId,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.OBJECTION_PAID,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return { payment, refund: null, deduplicated: false };
    });

    return result;
  }

  async getObjectionPayment(objectionId: string, requesterCandidateId?: string) {
    const payment = await this.prisma.objectionPayment.findUnique({
      where: { objectionId },
    });
    if (!payment) {
      throw new DomainError(404, `Objection payment for ${objectionId} not found`);
    }
    if (requesterCandidateId && payment.candidateId !== requesterCandidateId) {
      throw new DomainError(403, 'Cannot view objection payment belonging to another candidate');
    }
    const refund = await this.prisma.objectionRefund.findUnique({
      where: { objectionId },
    });
    return { payment, refund };
  }

  async listObjectionPayments(params: { candidateId?: string; page?: number; limit?: number }) {
    const page = Math.max(params.page ?? 1, 1);
    const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
    const where: Prisma.ObjectionPaymentWhereInput = params.candidateId
      ? { candidateId: params.candidateId }
      : {};
    const [payments, totalCount] = await Promise.all([
      this.prisma.objectionPayment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          candidate: { select: { email: true, fullName: true } },
        },
      }),
      this.prisma.objectionPayment.count({ where }),
    ]);
    const refunds = await this.prisma.objectionRefund.findMany({
      where: { objectionId: { in: payments.map((p) => p.objectionId) } },
    });
    const refundByObj = new Map(refunds.map((r) => [r.objectionId, r]));
    return {
      count: payments.length,
      totalCount,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalCount / limit)),
      items: payments.map((p) => ({
        ...p,
        refund: refundByObj.get(p.objectionId) ?? null,
      })),
    };
  }

  async processObjectionUpheldRefund(params: {
    eventId: string;
    correlationId: string;
    payload: ObjectionUpheldPayload;
  }) {
    const consumerName = 'application-objection-refund-consumer';
    const existingEvent = await this.prisma.processedEvent.findUnique({
      where: { eventId_consumerName: { eventId: params.eventId, consumerName } },
    });
    if (existingEvent) {
      return { outcome: 'DUPLICATE_EVENT' as const };
    }

    const existingRefund = await this.prisma.objectionRefund.findUnique({
      where: { objectionId: params.payload.objectionId },
    });
    if (existingRefund) {
      await this.prisma.processedEvent.createMany({
        data: [{ eventId: params.eventId, consumerName }],
        skipDuplicates: true,
      });
      return { outcome: 'ALREADY_REFUNDED' as const, refund: existingRefund };
    }

    const payment = await this.prisma.objectionPayment.findUnique({
      where: { objectionId: params.payload.objectionId },
    });
    if (!payment || (payment.status !== 'CAPTURED' && payment.status !== 'REFUNDED')) {
      throw new DomainError(
        409,
        `Cannot refund objection ${params.payload.objectionId}: captured payment record missing`,
      );
    }

    const merchantRefundRef = `RFD-${params.payload.objectionId.replace(/-/g, '').slice(0, 18).toUpperCase()}`;
    const gatewayRefund = await this.gateway.refund({
      objectionId: params.payload.objectionId,
      merchantRefundRef,
      candidateId: payment.candidateId,
      amountInr: OBJECTION_FEE_INR,
    });

    const now = await this.clock.now();
    const persisted = await this.prisma.$transaction(async (tx) => {
      const dupCheck = await tx.objectionRefund.findUnique({
        where: { objectionId: params.payload.objectionId },
      });
      await tx.processedEvent.createMany({
        data: [{ eventId: params.eventId, consumerName }],
        skipDuplicates: true,
      });
      if (dupCheck) {
        return { outcome: 'ALREADY_REFUNDED' as const, refund: dupCheck };
      }

      const refund = await tx.objectionRefund.create({
        data: {
          id: randomUUID(),
          objectionId: params.payload.objectionId,
          candidateId: payment.candidateId,
          merchantRefundRef,
          gatewayRefundId: gatewayRefund.gatewayRefundId,
          amountInr: OBJECTION_FEE_INR,
          status: 'REFUNDED',
          refundedAt: new Date(gatewayRefund.refundedAt),
        },
      });

      await tx.objectionPayment.update({
        where: { objectionId: params.payload.objectionId },
        data: { status: 'REFUNDED' },
      });

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.OBJECTION_REFUNDED,
        schemaVersion: 1,
        correlationId: params.correlationId,
        occurredAt: now,
        producer: 'application-service',
        aggregateId: params.payload.objectionId,
        payload: {
          objectionRefundId: refund.id,
          objectionId: refund.objectionId,
          candidateId: refund.candidateId,
          amountInr: OBJECTION_FEE_INR,
          merchantRefundRef: refund.merchantRefundRef,
          gatewayRefundId: refund.gatewayRefundId,
          refundedAt: refund.refundedAt.toISOString(),
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: params.payload.objectionId,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.OBJECTION_REFUNDED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return { outcome: 'REFUNDED' as const, refund };
    });

    return persisted;
  }

  async getCandidateContacts(candidateIds: string[]) {
    if (candidateIds.length === 0) return [];
    return this.prisma.candidate.findMany({
      where: { id: { in: candidateIds } },
      select: { id: true, phone: true, email: true, fullName: true },
    });
  }
}
