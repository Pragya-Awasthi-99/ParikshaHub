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
  RESULT_PROJECTION: 'q.result.projection',
  NOTIFY_DISPATCH: 'q.notify.dispatch',
  NOTIFY_DEPARTMENT: 'q.notify.department',
  SYSTEM_SMOKE: 'q.system.smoke',
} as const;

export const EVENT_TYPES = {
  SYSTEM_SMOKE_PING: 'system.smoke.ping',
  APPLICATION_PAID: 'application.payment.confirmed',
  APPLICATION_PHOTO_UPDATED: 'application.photo.updated',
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
  OBJECTION_UPHELD: 'evaluation.objection.upheld',
} as const;

export const PRIORITY_LEVELS = {
  BULK: 1,
  STANDARD: 5,
  URGENT: 9,
} as const;

export const smokePingPayloadSchema = z.object({
  pingId: z.string().min(1),
  originService: z.string().min(1),
});

export type SmokePingPayload = z.infer<typeof smokePingPayloadSchema>;
