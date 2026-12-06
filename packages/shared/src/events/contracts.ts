import { z } from 'zod';

export const EXCHANGES = {
  DOMAIN_EVENTS: 'parikshahub.events',
  DEAD_LETTER: 'parikshahub.dlx',
} as const;

export const QUEUES = {
  EXAM_ALLOCATION: 'q.exam.allocation',
  EXAM_ADMIT_CARD: 'q.exam.admit-card',
  EVAL_SHEET_INGESTION: 'q.eval.sheet-ingestion',
  EVAL_SCORING: 'q.eval.scoring',
  EVAL_OBJECTIONS: 'q.eval.objections',
  RESULT_PROJECTION: 'q.result.projection',
  APP_OBJECTION_REFUND: 'q.app.objection-refund',
  NOTIFY_DISPATCH: 'q.notify.dispatch',
  NOTIFY_DEPARTMENT: 'q.notify.department',
  SYSTEM_SMOKE: 'q.system.smoke',
} as const;

export const EVENT_TYPES = {
  SYSTEM_SMOKE_PING: 'system.smoke.ping',
  APPLICATION_PAID: 'application.payment.confirmed',
  APPLICATION_PHOTO_UPDATED: 'application.photo.updated',
  ALLOCATION_RUN_REQUESTED: 'examination.allocation.run-requested',
  SEAT_ALLOCATED: 'examination.seat.allocated',
  CENTRE_CANCELLED: 'examination.centre.cancelled',
  ADMIT_CARD_REQUESTED: 'examination.admit-card.requested',
  ADMIT_CARD_ISSUED: 'examination.admit-card.issued',
  ATTENDANCE_RECORDED: 'examination.attendance.recorded',
  SHEET_INGESTED: 'evaluation.sheet.ingested',
  ANSWER_KEY_REVISED: 'evaluation.answer-key.revised',
  SCORING_COMPLETED: 'evaluation.scoring.completed',
  RESULT_PUBLISHED: 'result.published',
  RESULT_REVISED: 'result.revised',
  OBJECTION_PAID: 'application.objection.paid',
  OBJECTION_UPHELD: 'evaluation.objection.upheld',
  OBJECTION_REFUNDED: 'application.objection.refunded',
} as const;

export const PRIORITY_LEVELS = {
  BULK: 1,
  STANDARD: 5,
  URGENT: 9,
} as const;

export const EXAM_FEE_INR = 500;
export const OBJECTION_FEE_INR = 100;
export const WAIVER_ELIGIBLE_CATEGORIES = ['SC', 'ST', 'PWD'] as const;

export const smokePingPayloadSchema = z.object({
  pingId: z.string().min(1),
  originService: z.string().min(1),
});

export const applicationPaymentConfirmedPayloadSchema = z.object({
  applicationId: z.string().uuid(),
  applicationNumber: z.string().min(1),
  candidateId: z.string().uuid(),
  fullName: z.string().optional(),
  dob: z.string().optional(),
  photoKey: z.string().nullable().optional(),
  paymentMode: z.enum(['GATEWAY', 'WAIVER']),
  amountPaidInr: z.number().int().min(0),
  paymentIntentId: z.string().uuid().optional(),
  merchantTxnRef: z.string().min(1).optional(),
  gatewayTxnId: z.string().min(1).optional(),
  districtPrefs: z.tuple([z.string(), z.string(), z.string()]),
  requiresGroundFloor: z.boolean(),
  requiresScribe: z.boolean(),
  submittedAt: z.string().datetime(),
  confirmedAt: z.string().datetime(),
});

export const applicationPhotoUpdatedPayloadSchema = z.object({
  candidateId: z.string().uuid(),
  photoKey: z.string().min(1),
  updatedAt: z.string().datetime(),
});

export const admitCardRequestedPayloadSchema = z.object({
  admitCardId: z.string().uuid(),
  batchRunId: z.string().uuid(),
  applicationId: z.string().uuid(),
  cardVersion: z.number().int().positive(),
  priority: z.number().int().min(1).max(10).default(1),
  expectedPhotoKey: z.string().nullable().optional(),
  delayMs: z.number().int().min(0).max(5000).optional(),
});

export const centreCancelledPayloadSchema = z.object({
  cancellationRunId: z.string().uuid(),
  centreId: z.string().uuid(),
  centreCode: z.string().min(1),
  reason: z.string().min(1),
  reallocatedCount: z.number().int().min(0),
  unallocatedCount: z.number().int().min(0),
  cancelledAt: z.string().datetime(),
  notifications: z.array(
    z.object({
      candidateId: z.string().uuid(),
      applicationId: z.string().uuid(),
      reallocated: z.boolean(),
      oldRollNumber: z.string().min(1),
      newRollNumber: z.string().nullable(),
      newCentreCode: z.string().nullable(),
      newShiftCode: z.string().nullable(),
    }),
  ),
});

export const sheetIngestedPayloadSchema = z.object({
  answerSheetId: z.string().uuid(),
  batchSessionId: z.string().uuid(),
  rollNumber: z.string().min(1),
  s3Bucket: z.string().min(1),
  s3Key: z.string().min(1),
  imageSha256: z.string().min(1),
  centreCode: z.string().min(1),
  shiftCode: z.string().min(1),
});

export const answerKeyRevisedPayloadSchema = z.object({
  scope: z.string().min(1),
  shiftCode: z.string().min(1),
  answerKeyId: z.string().uuid(),
  keyVersion: z.number().int().positive(),
  stage: z.enum(['PROVISIONAL', 'REVISED']),
  revisionReason: z.string().nullable().optional(),
  scoringJobId: z.string().uuid(),
  chunkSize: z.number().int().positive().optional(),
  chunkDelayMs: z.number().int().min(0).max(5000).optional(),
});

export const scoringCompletedPayloadSchema = z.object({
  scope: z.string().min(1),
  normalisationRunId: z.string().uuid(),
  normalisationVersion: z.number().int().positive(),
  stage: z.enum(['PROVISIONAL', 'REVISED']),
  totalSheets: z.number().int().min(0),
  overallMean: z.number(),
  overallStdDev: z.number(),
  shiftCodes: z.array(z.string()),
  answerKeyVersions: z.record(z.string(), z.number().int().positive()),
});

export const objectionPaidPayloadSchema = z.object({
  objectionPaymentId: z.string().uuid(),
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  amountInr: z.number().int().positive(),
  merchantTxnRef: z.string().min(1),
  gatewayTxnId: z.string().min(1),
  paidAt: z.string().datetime(),
});

export const objectionUpheldPayloadSchema = z.object({
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  answerKeyId: z.string().uuid(),
  scope: z.string().min(1),
  shiftCode: z.string().min(1),
  questionNo: z.number().int().min(1).max(150),
  proposedAnswer: z.string().min(1),
  resolvedBy: z.string().min(1),
  resolvedAt: z.string().datetime(),
});

export const objectionRefundedPayloadSchema = z.object({
  objectionRefundId: z.string().uuid(),
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  amountInr: z.number().int().positive(),
  merchantRefundRef: z.string().min(1),
  gatewayRefundId: z.string().min(1),
  refundedAt: z.string().datetime(),
});

export const resultPublishedPayloadSchema = z.object({
  publicationRunId: z.string().uuid(),
  scope: z.string().min(1),
  normalisationRunId: z.string().uuid(),
  normalisationVersion: z.number().int().positive(),
  totalCandidates: z.number().int().min(0),
  publishedAt: z.string().datetime(),
});

export type SmokePingPayload = z.infer<typeof smokePingPayloadSchema>;
export type ApplicationPaymentConfirmedPayload = z.infer<
  typeof applicationPaymentConfirmedPayloadSchema
>;
export type ApplicationPhotoUpdatedPayload = z.infer<
  typeof applicationPhotoUpdatedPayloadSchema
>;
export type AdmitCardRequestedPayload = z.infer<typeof admitCardRequestedPayloadSchema>;
export type CentreCancelledPayload = z.infer<typeof centreCancelledPayloadSchema>;
export type SheetIngestedPayload = z.infer<typeof sheetIngestedPayloadSchema>;
export type AnswerKeyRevisedPayload = z.infer<typeof answerKeyRevisedPayloadSchema>;
export type ScoringCompletedPayload = z.infer<typeof scoringCompletedPayloadSchema>;
export type ObjectionPaidPayload = z.infer<typeof objectionPaidPayloadSchema>;
export type ObjectionUpheldPayload = z.infer<typeof objectionUpheldPayloadSchema>;
export type ObjectionRefundedPayload = z.infer<typeof objectionRefundedPayloadSchema>;
export type ResultPublishedPayload = z.infer<typeof resultPublishedPayloadSchema>;
