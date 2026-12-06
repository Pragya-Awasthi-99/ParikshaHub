import { createHmac, randomUUID } from 'node:crypto';
import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  type Logger,
  requireTestControlAuth,
  type TestControlConfig,
} from '@parikshahub/shared';
import { z } from 'zod';
import {
  computeBatchManifestSha256,
  generateDeterministicSheetPng,
  type ScanningHubRunRecord,
} from './scanning-hub';

export interface SimulatorFaultConfig {
  payment: {
    timeoutFirstAttempt: boolean;
    timeoutDelayMs: number;
    timeoutResponseCode: number;
    duplicateCallbackCount: number;
    disagreeStatusVsCallback: boolean;
    statusQueryOverride: 'NONE' | 'CAPTURED' | 'FAILED' | 'PENDING';
    forceFailCharge: boolean;
    failFirstRefundAttempt: boolean;
    forceFailRefund: boolean;
  };
  sms: {
    rateLimitPerSec: number;
    silentDropRate: number;
  };
  whatsapp: {
    receiptDelayMs: number;
  };
  scanningHub: {
    abortUploadAfterChunks: number | null;
    abortAfterSheets: number | null;
    simulateChunkDrop: boolean;
    corruptRate: number;
    unreadableRate: number;
  };
  department: {
    down: boolean;
  };
}

export interface GatewayOrderRecord {
  merchantTxnRef: string;
  gatewayTxnId: string;
  applicationId?: string;
  amountInr: number;
  status: 'CAPTURED' | 'FAILED' | 'PENDING';
  captureCount: number;
  attemptCount: number;
  callbackUrl?: string;
  createdAt: string;
  callbacksSent: Array<{
    deliveryId: string;
    reportedStatus: 'CAPTURED' | 'FAILED';
    sentAt: string;
    responseStatus: number;
  }>;
}

export interface GatewayRefundRecord {
  objectionId: string;
  merchantRefundRef: string;
  gatewayRefundId: string;
  candidateId?: string;
  amountInr: number;
  status: 'REFUNDED' | 'FAILED';
  refundCount: number;
  attemptCount: number;
  refundedAt: string;
}

export interface SmsDispatchRecord {
  providerMessageId: string;
  to: string;
  candidateId?: string;
  eventType?: string;
  referenceId?: string;
  message: string;
  acceptedAt: string;
  silentlyDropped: boolean;
}

export interface WhatsappDispatchRecord {
  providerMessageId: string;
  to: string;
  candidateId?: string;
  eventType?: string;
  referenceId?: string;
  message: string;
  acceptedAt: string;
  acceptedAtMs: number;
  deliverAfterMs: number;
}

export function createDefaultFaultConfig(smsRateLimitPerSec = 100): SimulatorFaultConfig {
  return {
    payment: {
      timeoutFirstAttempt: false,
      timeoutDelayMs: 2500,
      timeoutResponseCode: 504,
      duplicateCallbackCount: 1,
      disagreeStatusVsCallback: false,
      statusQueryOverride: 'NONE',
      forceFailCharge: false,
      failFirstRefundAttempt: false,
      forceFailRefund: false,
    },
    sms: {
      rateLimitPerSec: smsRateLimitPerSec,
      silentDropRate: 0,
    },
    whatsapp: {
      receiptDelayMs: 500,
    },
    scanningHub: {
      abortUploadAfterChunks: null,
      abortAfterSheets: null,
      simulateChunkDrop: false,
      corruptRate: 0,
      unreadableRate: 0,
    },
    department: {
      down: false,
    },
  };
}

const faultPatchSchema = z.object({
  payment: z
    .object({
      timeoutFirstAttempt: z.boolean().optional(),
      timeoutDelayMs: z.number().int().min(0).max(30000).optional(),
      timeoutResponseCode: z.number().int().min(408).max(599).optional(),
      duplicateCallbackCount: z.number().int().min(1).max(10).optional(),
      disagreeStatusVsCallback: z.boolean().optional(),
      statusQueryOverride: z.enum(['NONE', 'CAPTURED', 'FAILED', 'PENDING']).optional(),
      forceFailCharge: z.boolean().optional(),
      failFirstRefundAttempt: z.boolean().optional(),
      forceFailRefund: z.boolean().optional(),
    })
    .optional(),
  sms: z
    .object({
      rateLimitPerSec: z.number().int().min(1).max(10000).optional(),
      silentDropRate: z.number().min(0).max(1).optional(),
    })
    .optional(),
  whatsapp: z
    .object({
      receiptDelayMs: z.number().int().min(0).max(60000).optional(),
    })
    .optional(),
  scanningHub: z
    .object({
      abortUploadAfterChunks: z.number().int().min(1).nullable().optional(),
      abortAfterSheets: z.number().int().min(0).nullable().optional(),
      simulateChunkDrop: z.boolean().optional(),
      corruptRate: z.number().min(0).max(1).optional(),
      unreadableRate: z.number().min(0).max(1).optional(),
    })
    .optional(),
  department: z
    .object({
      down: z.boolean().optional(),
    })
    .optional(),
});

const chargeRequestSchema = z.object({
  merchantTxnRef: z.string().min(1),
  applicationId: z.string().optional(),
  amountInr: z.number().int().positive(),
  callbackUrl: z.string().url().optional(),
});

const triggerCallbackSchema = z.object({
  merchantTxnRef: z.string().min(1),
  callbackUrl: z.string().url().optional(),
  status: z.enum(['CAPTURED', 'FAILED']).optional(),
  deliveryId: z.string().min(1).optional(),
  repeatCount: z.number().int().min(1).max(10).optional(),
});

const refundRequestSchema = z.object({
  objectionId: z.string().min(1),
  merchantRefundRef: z.string().min(1),
  candidateId: z.string().optional(),
  amountInr: z.number().int().positive(),
});

const smsSendSchema = z.object({
  to: z.string().min(4),
  message: z.string().min(1),
  candidateId: z.string().optional(),
  eventType: z.string().optional(),
  referenceId: z.string().optional(),
});

const smsReceiptsQuerySchema = z.object({
  messageIds: z.array(z.string().min(1)).max(5000),
});

const scanningHubUploadSchema = z.object({
  hubCode: z.string().min(2).max(32).default('HUB-SCAN-01'),
  batchKey: z.string().min(3).max(120).optional(),
  examScope: z.string().min(2).max(48).default('GLOBAL'),
  centreCode: z.string().min(2).max(32),
  shiftCode: z.string().min(2).max(16).default('SHIFT_1'),
  rollNumbers: z.array(z.string().min(3)).max(500).optional(),
  answersByRoll: z.record(z.string(), z.array(z.string()).length(150)).optional(),
  limit: z.number().int().positive().max(500).default(25),
  seed: z.number().int().default(42),
  useChunkedTransfer: z.boolean().default(false),
  chunkSizeBytes: z.number().int().min(128).max(65536).default(512),
  abortAfterSheets: z.number().int().min(0).nullable().optional(),
  abortAfterChunks: z.number().int().min(1).nullable().optional(),
  corruptAtIndex: z.number().int().min(0).nullable().optional(),
  retryAfterCorruption: z.boolean().default(true),
  forceResendAll: z.boolean().default(false),
  completeOnSuccess: z.boolean().default(true),
});

export interface SimulatorsAppDeps {
  logger: Logger;
  testControls: TestControlConfig;
  departmentWebhookSecret: string;
  smsRateLimitPerSec: number;
  evaluationUrl?: string;
  examinationUrl?: string;
}

export function buildSimulatorsApp(deps: SimulatorsAppDeps) {
  const faultState = createDefaultFaultConfig(deps.smsRateLimitPerSec);
  const paymentOrders = new Map<string, GatewayOrderRecord>();
  const refundRecords = new Map<string, GatewayRefundRecord>();
  const refundAttempts = new Map<string, number>();
  const smsRecords = new Map<string, SmsDispatchRecord>();
  const smsSendTimestampsMs: number[] = [];
  const whatsappRecords = new Map<string, WhatsappDispatchRecord>();
  const departmentInbox: Array<{ receivedAt: string; verified: boolean; payload: unknown }> = [];
  const scanningHubRuns: ScanningHubRunRecord[] = [];
  const evaluationUrl = (deps.evaluationUrl ?? 'http://evaluation-service:4003').replace(/\/$/, '');
  const examinationUrl = (deps.examinationUrl ?? 'http://examination-service:4002').replace(
    /\/$/,
    '',
  );

  const app = createBaseApp({
    serviceName: 'simulators',
    logger: deps.logger,
    readinessChecks: [{ name: 'simulators-memory-state', check: async () => true }],
  });

  app.get('/simulators/info', (_req, res) => {
    res.json({
      service: 'simulators',
      endpoints: ['payment', 'sms', 'whatsapp', 'scanning-hub', 'department'],
      testControlsEnabled: deps.testControls.enableTestControls,
    });
  });

  // Authorized fault-injection control plane (strictly gated)
  const testAuth = requireTestControlAuth(deps.testControls);

  app.get('/internal/faults', testAuth, (_req, res) => {
    res.json(faultState);
  });

  app.patch('/internal/faults', testAuth, (req, res) => {
    const parsed = faultPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    if (parsed.data.payment) Object.assign(faultState.payment, parsed.data.payment);
    if (parsed.data.sms) Object.assign(faultState.sms, parsed.data.sms);
    if (parsed.data.whatsapp) Object.assign(faultState.whatsapp, parsed.data.whatsapp);
    if (parsed.data.scanningHub) Object.assign(faultState.scanningHub, parsed.data.scanningHub);
    if (parsed.data.department) Object.assign(faultState.department, parsed.data.department);
    res.json(faultState);
  });

  app.post('/internal/faults/reset', testAuth, (_req, res) => {
    Object.assign(faultState, createDefaultFaultConfig(deps.smsRateLimitPerSec));
    paymentOrders.clear();
    refundRecords.clear();
    refundAttempts.clear();
    smsRecords.clear();
    smsSendTimestampsMs.length = 0;
    whatsappRecords.clear();
    departmentInbox.length = 0;
    scanningHubRuns.length = 0;
    res.json(faultState);
  });

  // Payment Gateway Simulator
  app.post('/simulators/payment/charge', async (req, res) => {
    const parsed = chargeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const { merchantTxnRef, applicationId, amountInr, callbackUrl } = parsed.data;
    let order = paymentOrders.get(merchantTxnRef);

    if (!order) {
      const status = faultState.payment.forceFailCharge ? 'FAILED' : 'CAPTURED';
      order = {
        merchantTxnRef,
        gatewayTxnId: `GW-${randomUUID().slice(0, 12).toUpperCase()}`,
        applicationId,
        amountInr,
        status,
        captureCount: status === 'CAPTURED' ? 1 : 0,
        attemptCount: 1,
        callbackUrl,
        createdAt: new Date().toISOString(),
        callbacksSent: [],
      };
      paymentOrders.set(merchantTxnRef, order);
    } else {
      order.attemptCount += 1;
      if (callbackUrl) order.callbackUrl = callbackUrl;
    }

    if (faultState.payment.timeoutFirstAttempt && order.attemptCount === 1) {
      if (faultState.payment.timeoutDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, faultState.payment.timeoutDelayMs));
      }
      if (!res.headersSent) {
        res.status(faultState.payment.timeoutResponseCode).json({
          error: 'Simulated payment gateway timeout',
          merchantTxnRef,
        });
      }
      return;
    }

    res.status(200).json({
      merchantTxnRef: order.merchantTxnRef,
      gatewayTxnId: order.gatewayTxnId,
      amountInr: order.amountInr,
      status: order.status,
      captureCount: order.captureCount,
    });
  });

  app.get('/simulators/payment/status/:merchantTxnRef', (req, res) => {
    const order = paymentOrders.get(req.params.merchantTxnRef);
    if (!order) {
      res.status(404).json({
        merchantTxnRef: req.params.merchantTxnRef,
        status: 'NOT_FOUND',
      });
      return;
    }

    let reportedStatus: 'CAPTURED' | 'FAILED' | 'PENDING' = order.status;
    if (faultState.payment.statusQueryOverride !== 'NONE') {
      reportedStatus = faultState.payment.statusQueryOverride;
    } else if (faultState.payment.disagreeStatusVsCallback) {
      reportedStatus = order.status === 'CAPTURED' ? 'FAILED' : 'CAPTURED';
    }

    res.json({
      merchantTxnRef: order.merchantTxnRef,
      gatewayTxnId: order.gatewayTxnId,
      amountInr: order.amountInr,
      status: reportedStatus,
      actualStatus: order.status,
      captureCount: order.captureCount,
    });
  });

  app.post('/simulators/payment/callbacks/send', testAuth, async (req, res) => {
    const parsed = triggerCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const order = paymentOrders.get(parsed.data.merchantTxnRef);
    if (!order) {
      res.status(404).json({ error: 'Unknown merchantTxnRef in gateway ledger' });
      return;
    }

    const targetUrl = parsed.data.callbackUrl ?? order.callbackUrl;
    if (!targetUrl) {
      res.status(400).json({ error: 'No callbackUrl registered or supplied' });
      return;
    }

    const count = parsed.data.repeatCount ?? faultState.payment.duplicateCallbackCount;
    const reportedStatus =
      parsed.data.status ?? (order.status === 'FAILED' ? 'FAILED' : 'CAPTURED');

    const deliveries = [];
    for (let i = 0; i < count; i += 1) {
      const deliveryId =
        parsed.data.deliveryId && i === 0 ? parsed.data.deliveryId : `CB-${randomUUID()}`;
      const body = {
        deliveryId,
        merchantTxnRef: order.merchantTxnRef,
        gatewayTxnId: order.gatewayTxnId,
        status: reportedStatus,
        amountInr: order.amountInr,
        sentAt: new Date().toISOString(),
      };

      const resp = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const respJson = await resp.json().catch(() => ({}));
      const record = {
        deliveryId,
        reportedStatus,
        sentAt: body.sentAt,
        responseStatus: resp.status,
      };
      order.callbacksSent.push(record);
      deliveries.push({ ...record, responseBody: respJson });
    }

    res.json({ merchantTxnRef: order.merchantTxnRef, deliveries });
  });

  app.get('/simulators/payment/ledger', testAuth, (req, res) => {
    const applicationId =
      typeof req.query.applicationId === 'string' ? req.query.applicationId : undefined;
    const items = Array.from(paymentOrders.values()).filter(
      (o) => !applicationId || o.applicationId === applicationId,
    );
    const totalCaptures = items.reduce((sum, o) => sum + o.captureCount, 0);
    res.json({ count: items.length, totalCaptures, items });
  });

  app.post('/simulators/payment/refund', (req, res) => {
    const parsed = refundRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { objectionId, merchantRefundRef, candidateId, amountInr } = parsed.data;
    const attempts = (refundAttempts.get(objectionId) ?? 0) + 1;
    refundAttempts.set(objectionId, attempts);

    if (faultState.payment.forceFailRefund) {
      res.status(422).json({ error: 'Payment gateway forced refund failure' });
      return;
    }

    if (faultState.payment.failFirstRefundAttempt && attempts === 1) {
      res.status(503).json({ error: 'Simulated transient refund gateway error on attempt 1' });
      return;
    }

    const existing = refundRecords.get(objectionId);
    if (existing) {
      existing.attemptCount = attempts;
      res.json({
        ...existing,
        idempotentReplay: true,
      });
      return;
    }

    const record: GatewayRefundRecord = {
      objectionId,
      merchantRefundRef,
      gatewayRefundId: `RFD-${randomUUID().slice(0, 12).toUpperCase()}`,
      candidateId,
      amountInr,
      status: 'REFUNDED',
      refundCount: 1,
      attemptCount: attempts,
      refundedAt: new Date().toISOString(),
    };
    refundRecords.set(objectionId, record);
    res.json({
      ...record,
      idempotentReplay: false,
    });
  });

  app.get('/simulators/payment/refunds', testAuth, (req, res) => {
    const objectionId =
      typeof req.query.objectionId === 'string' ? req.query.objectionId : undefined;
    const items = Array.from(refundRecords.values()).filter(
      (r) => !objectionId || r.objectionId === objectionId,
    );
    const totalRefunds = items.reduce((sum, r) => sum + r.refundCount, 0);
    res.json({ count: items.length, totalRefunds, items });
  });

  // SMS Simulator: strict per-second window (100 msg/s default -> 429) + silent drop (without notifying caller)
  app.post('/simulators/sms/send', (req, res) => {
    const parsed = smsSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const nowMs = Date.now();
    while (smsSendTimestampsMs.length > 0 && nowMs - (smsSendTimestampsMs[0] ?? nowMs) >= 1000) {
      smsSendTimestampsMs.shift();
    }
    if (smsSendTimestampsMs.length >= faultState.sms.rateLimitPerSec) {
      const oldestMs = smsSendTimestampsMs[0] ?? nowMs;
      const retryAfterMs = Math.max(50, 1000 - (nowMs - oldestMs));
      res.status(429).json({
        error: `SMS provider rate limit exceeded (${faultState.sms.rateLimitPerSec} msg/sec)`,
        retryAfterMs,
      });
      return;
    }
    smsSendTimestampsMs.push(nowMs);

    const dropRate = faultState.sms.silentDropRate;
    const silentlyDropped = dropRate >= 1 ? true : dropRate <= 0 ? false : Math.random() < dropRate;
    const providerMessageId = `SMS-${randomUUID().slice(0, 12).toUpperCase()}`;

    smsRecords.set(providerMessageId, {
      providerMessageId,
      to: parsed.data.to,
      candidateId: parsed.data.candidateId,
      eventType: parsed.data.eventType,
      referenceId: parsed.data.referenceId,
      message: parsed.data.message,
      acceptedAt: new Date(nowMs).toISOString(),
      silentlyDropped,
    });

    // Never leak silent drop to the caller: gateway always reports accepted
    res.status(202).json({
      accepted: true,
      status: 'accepted',
      providerMessageId,
    });
  });

  app.post('/simulators/sms/receipts/query', (req, res) => {
    const parsed = smsReceiptsQuerySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const receipts = parsed.data.messageIds.map((messageId) => {
      const rec = smsRecords.get(messageId);
      if (!rec) {
        return { providerMessageId: messageId, status: 'UNKNOWN' as const };
      }
      if (rec.silentlyDropped) {
        return { providerMessageId: messageId, status: 'PENDING' as const };
      }
      return {
        providerMessageId: messageId,
        status: 'DELIVERED' as const,
        confirmedAt: rec.acceptedAt,
      };
    });
    res.json({ receipts });
  });

  // WhatsApp Simulator: reliable delivery with delayed delivery receipt
  app.post('/simulators/whatsapp/send', (req, res) => {
    const parsed = smsSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const nowMs = Date.now();
    const providerMessageId = `WA-${randomUUID().slice(0, 12).toUpperCase()}`;
    whatsappRecords.set(providerMessageId, {
      providerMessageId,
      to: parsed.data.to,
      candidateId: parsed.data.candidateId,
      eventType: parsed.data.eventType,
      referenceId: parsed.data.referenceId,
      message: parsed.data.message,
      acceptedAt: new Date(nowMs).toISOString(),
      acceptedAtMs: nowMs,
      deliverAfterMs: faultState.whatsapp.receiptDelayMs,
    });
    res.status(202).json({
      accepted: true,
      status: 'accepted',
      providerMessageId,
      receiptDelayMs: faultState.whatsapp.receiptDelayMs,
    });
  });

  app.get('/simulators/whatsapp/status/:messageId', (req, res) => {
    const rec = whatsappRecords.get(req.params.messageId);
    if (!rec) {
      res.status(404).json({ error: 'WhatsApp message not found' });
      return;
    }
    const elapsed = Date.now() - rec.acceptedAtMs;
    const delivered = elapsed >= rec.deliverAfterMs;
    res.json({
      providerMessageId: rec.providerMessageId,
      status: delivered ? 'DELIVERED' : 'PENDING',
      acceptedAt: rec.acceptedAt,
      confirmedAt: delivered
        ? new Date(rec.acceptedAtMs + rec.deliverAfterMs).toISOString()
        : null,
    });
  });

  app.get('/simulators/notifications/audit', testAuth, (req, res) => {
    const referenceId =
      typeof req.query.referenceId === 'string' ? req.query.referenceId : undefined;
    const smsItems = Array.from(smsRecords.values()).filter(
      (r) => !referenceId || r.referenceId === referenceId,
    );
    const waItems = Array.from(whatsappRecords.values()).filter(
      (r) => !referenceId || r.referenceId === referenceId,
    );
    res.json({
      sms: {
        acceptedCount: smsItems.length,
        deliveredCount: smsItems.filter((i) => !i.silentlyDropped).length,
        silentlyDroppedCount: smsItems.filter((i) => i.silentlyDropped).length,
        items: smsItems,
      },
      whatsapp: {
        count: waItems.length,
        items: waItems,
      },
    });
  });

  app.post('/simulators/department/webhook', (req, res) => {
    if (faultState.department.down) {
      res.status(503).json({ error: 'Department endpoint simulated downtime' });
      return;
    }
    const sig = req.header('x-parikshahub-signature') ?? '';
    const expected = createHmac('sha256', deps.departmentWebhookSecret)
      .update(JSON.stringify(req.body ?? {}))
      .digest('hex');
    const verified = sig === expected;
    departmentInbox.push({
      receivedAt: new Date().toISOString(),
      verified,
      payload: req.body,
    });
    res.status(verified ? 200 : 401).json({ verified });
  });

  app.get('/simulators/department/inbox', testAuth, (_req, res) => {
    res.json({ count: departmentInbox.length, items: departmentInbox });
  });

  app.get('/simulators/scanning-hub/runs', (_req, res) => {
    res.json({
      count: scanningHubRuns.length,
      items: [...scanningHubRuns].reverse(),
    });
  });

  app.post('/simulators/scanning-hub/upload-batch', async (req, res) => {
    const parsed = scanningHubUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const input = parsed.data;
    const startedAt = new Date().toISOString();
    const runId = `HUBRUN-${randomUUID().slice(0, 8).toUpperCase()}`;
    const batchKey =
      input.batchKey ??
      `${input.hubCode}-${input.centreCode}-${input.shiftCode}-${input.seed}`;

    const forwardedAuthHeaders: Record<string, string> = {};
    if (typeof req.headers.authorization === 'string') {
      forwardedAuthHeaders.authorization = req.headers.authorization;
    }
    if (typeof req.headers.cookie === 'string') {
      forwardedAuthHeaders.cookie = req.headers.cookie;
    }

    let rollNumbers = input.rollNumbers ? [...input.rollNumbers] : [];
    if (rollNumbers.length === 0) {
      const pageSize = Math.min(input.limit, 100);
      let page = 1;
      while (rollNumbers.length < input.limit) {
        const qs = new URLSearchParams({
          centreCode: input.centreCode,
          shiftCode: input.shiftCode,
          status: 'ACTIVE',
          limit: String(pageSize),
          page: String(page),
        });
        const allocRes = await fetch(
          `${examinationUrl}/api/v1/examination/allocations?${qs.toString()}`,
          {
            headers: forwardedAuthHeaders,
            signal: AbortSignal.timeout(8000),
          },
        );
        if (!allocRes.ok) {
          res.status(502).json({
            error: `Failed to fetch allocated roll numbers from examination-service: HTTP ${allocRes.status}`,
          });
          return;
        }
        const allocJson = (await allocRes.json()) as {
          hasMore?: boolean;
          totalPages?: number;
          items: Array<{
            rollNumber: string;
            status: string;
            centreShift?: { shiftCode: string };
          }>;
        };
        const pageRolls = allocJson.items
          .filter(
            (item) =>
              (item.status === 'ACTIVE' || item.status === 'ALLOCATED') &&
              (!item.centreShift?.shiftCode || item.centreShift.shiftCode === input.shiftCode),
          )
          .map((item) => item.rollNumber);
        for (const r of pageRolls) {
          if (rollNumbers.length >= input.limit) break;
          rollNumbers.push(r);
        }
        const hasMore =
          typeof allocJson.hasMore === 'boolean'
            ? allocJson.hasMore
            : typeof allocJson.totalPages === 'number'
              ? page < allocJson.totalPages
              : false;
        if (!hasMore || allocJson.items.length === 0) break;
        page += 1;
      }
    }

    if (rollNumbers.length === 0) {
      res.status(404).json({
        error: `No allocated rollNumbers found for centre ${input.centreCode} (${input.shiftCode})`,
      });
      return;
    }

    const sheets = rollNumbers.map((rollNumber, index) => {
      const generated = generateDeterministicSheetPng({
        rollNumber,
        centreCode: input.centreCode,
        shiftCode: input.shiftCode,
        sequenceNo: index + 1,
        seed: input.seed,
        width: input.useChunkedTransfer ? 96 : 64,
        height: input.useChunkedTransfer ? 192 : 160,
        answers: input.answersByRoll?.[rollNumber],
      });
      return {
        rollNumber,
        sequenceNo: index + 1,
        buffer: generated.buffer,
        sha256: generated.sha256,
      };
    });

    const manifestSha256 = computeBatchManifestSha256(sheets);
    const initRes = await fetch(`${evaluationUrl}/api/v1/evaluation/batches/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: input.hubCode,
        batchKey,
        examScope: input.examScope,
        centreCode: input.centreCode,
        shiftCode: input.shiftCode,
        expectedCount: sheets.length,
        manifestSha256,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const initBody = (await initRes.json()) as {
      error?: string;
      session: { id: string };
      resumed: boolean;
      duplicateOfBatchId: string | null;
      uploadedRollNumbers: string[];
    };
    if (!initRes.ok) {
      res.status(initRes.status).json({ error: initBody.error ?? 'Failed initializing batch' });
      return;
    }

    const batchId = initBody.session.id;
    const alreadyUploaded = new Set(initBody.uploadedRollNumbers ?? []);
    const skippedRollNumbers: string[] = [];
    const uploadedRollNumbers: string[] = [];
    const deduplicatedRollNumbers: string[] = [];
    const corruptionRejectedRollNumbers: string[] = [];

    const effectiveAbortAfterSheets =
      input.abortAfterSheets !== undefined
        ? input.abortAfterSheets
        : faultState.scanningHub.abortAfterSheets;
    const effectiveAbortAfterChunks =
      input.abortAfterChunks !== undefined
        ? input.abortAfterChunks
        : faultState.scanningHub.simulateChunkDrop
          ? faultState.scanningHub.abortUploadAfterChunks
          : null;

    let uploadedInAttempt = 0;
    for (let idx = 0; idx < sheets.length; idx += 1) {
      const sheet = sheets[idx]!;
      if (!input.forceResendAll && alreadyUploaded.has(sheet.rollNumber)) {
        skippedRollNumbers.push(sheet.rollNumber);
        continue;
      }

      if (effectiveAbortAfterSheets !== null && uploadedInAttempt >= effectiveAbortAfterSheets) {
        const remainingRollNumbers = sheets
          .slice(idx)
          .map((s) => s.rollNumber)
          .filter((r) => input.forceResendAll || !alreadyUploaded.has(r));
        const run: ScanningHubRunRecord = {
          runId,
          hubCode: input.hubCode,
          batchKey,
          batchId,
          centreCode: input.centreCode,
          shiftCode: input.shiftCode,
          status: 'INTERRUPTED',
          interruptedReason: 'SIMULATED_NETWORK_DROP',
          rollNumbers,
          uploadedRollNumbers,
          skippedRollNumbers,
          deduplicatedRollNumbers,
          corruptionRejectedRollNumbers,
          resumed: initBody.resumed,
          duplicateOfBatchId: initBody.duplicateOfBatchId,
          startedAt,
          finishedAt: new Date().toISOString(),
        };
        scanningHubRuns.push(run);
        res.status(503).json({
          ...run,
          remainingRollNumbers,
          uploadedInAttempt,
        });
        return;
      }

      if (input.corruptAtIndex === idx) {
        const badSha = `${sheet.sha256.slice(0, -1)}${sheet.sha256.endsWith('0') ? '1' : '0'}`;
        const corruptRes = await fetch(
          `${evaluationUrl}/api/v1/evaluation/batches/${batchId}/sheets`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              rollNumber: sheet.rollNumber,
              sequenceNo: sheet.sequenceNo,
              imageSha256: badSha,
              imageBase64: sheet.buffer.toString('base64'),
            }),
            signal: AbortSignal.timeout(8000),
          },
        );
        if (corruptRes.status === 400) {
          corruptionRejectedRollNumbers.push(sheet.rollNumber);
        }
        if (!input.retryAfterCorruption) {
          continue;
        }
      }

      let uploadResBody: { deduplicated?: boolean; outcome?: string } = {};
      if (input.useChunkedTransfer) {
        const chunkSize = input.chunkSizeBytes;
        const totalChunks = Math.max(1, Math.ceil(sheet.buffer.length / chunkSize));
        for (let c = 0; c < totalChunks; c += 1) {
          if (effectiveAbortAfterChunks !== null && c >= effectiveAbortAfterChunks) {
            const run: ScanningHubRunRecord = {
              runId,
              hubCode: input.hubCode,
              batchKey,
              batchId,
              centreCode: input.centreCode,
              shiftCode: input.shiftCode,
              status: 'INTERRUPTED',
              interruptedReason: 'SIMULATED_CHUNK_DROP',
              rollNumbers,
              uploadedRollNumbers,
              skippedRollNumbers,
              deduplicatedRollNumbers,
              corruptionRejectedRollNumbers,
              resumed: initBody.resumed,
              duplicateOfBatchId: initBody.duplicateOfBatchId,
              startedAt,
              finishedAt: new Date().toISOString(),
            };
            scanningHubRuns.push(run);
            res.status(503).json({
              ...run,
              partialRollNumber: sheet.rollNumber,
              chunksSent: c,
              totalChunks,
            });
            return;
          }
          const slice = sheet.buffer.subarray(c * chunkSize, (c + 1) * chunkSize);
          const chunkRes = await fetch(
            `${evaluationUrl}/api/v1/evaluation/batches/${batchId}/sheets/${encodeURIComponent(
              sheet.rollNumber,
            )}/chunks/${c}`,
            {
              method: 'PUT',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                totalChunks,
                chunkBase64: slice.toString('base64'),
              }),
              signal: AbortSignal.timeout(8000),
            },
          );
          if (!chunkRes.ok) {
            const errJson = await chunkRes.json().catch(() => ({}));
            res.status(chunkRes.status).json({ error: 'Chunk upload failed', details: errJson });
            return;
          }
        }
        const commitRes = await fetch(
          `${evaluationUrl}/api/v1/evaluation/batches/${batchId}/sheets/${encodeURIComponent(
            sheet.rollNumber,
          )}/commit`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sequenceNo: sheet.sequenceNo,
              imageSha256: sheet.sha256,
            }),
            signal: AbortSignal.timeout(8000),
          },
        );
        uploadResBody = (await commitRes.json()) as {
          deduplicated?: boolean;
          outcome?: string;
          error?: string;
        };
        if (!commitRes.ok) {
          res.status(commitRes.status).json(uploadResBody);
          return;
        }
      } else {
        const uploadRes = await fetch(
          `${evaluationUrl}/api/v1/evaluation/batches/${batchId}/sheets`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              rollNumber: sheet.rollNumber,
              sequenceNo: sheet.sequenceNo,
              imageSha256: sheet.sha256,
              imageBase64: sheet.buffer.toString('base64'),
            }),
            signal: AbortSignal.timeout(8000),
          },
        );
        uploadResBody = (await uploadRes.json()) as {
          deduplicated?: boolean;
          outcome?: string;
          error?: string;
        };
        if (!uploadRes.ok) {
          res.status(uploadRes.status).json(uploadResBody);
          return;
        }
      }

      uploadedRollNumbers.push(sheet.rollNumber);
      if (uploadResBody.deduplicated) {
        deduplicatedRollNumbers.push(sheet.rollNumber);
      }
      uploadedInAttempt += 1;
    }

    let batchStatus: unknown = null;
    if (input.completeOnSuccess) {
      const completeRes = await fetch(
        `${evaluationUrl}/api/v1/evaluation/batches/${batchId}/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(8000),
        },
      );
      batchStatus = await completeRes.json();
      if (!completeRes.ok) {
        res.status(completeRes.status).json(batchStatus);
        return;
      }
    }

    const run: ScanningHubRunRecord = {
      runId,
      hubCode: input.hubCode,
      batchKey,
      batchId,
      centreCode: input.centreCode,
      shiftCode: input.shiftCode,
      status: 'COMPLETED',
      rollNumbers,
      uploadedRollNumbers,
      skippedRollNumbers,
      deduplicatedRollNumbers,
      corruptionRejectedRollNumbers,
      resumed: initBody.resumed,
      duplicateOfBatchId: initBody.duplicateOfBatchId,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    scanningHubRuns.push(run);
    res.status(200).json({
      ...run,
      totalSheets: sheets.length,
      batchStatus,
    });
  });

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
