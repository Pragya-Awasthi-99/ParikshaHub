import { createHmac, randomUUID } from 'node:crypto';
import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  type Logger,
  requireTestControlAuth,
  type TestControlConfig,
} from '@parikshahub/shared';
import { z } from 'zod';

export interface SimulatorFaultConfig {
  payment: {
    timeoutFirstAttempt: boolean;
    timeoutDelayMs: number;
    timeoutResponseCode: number;
    duplicateCallbackCount: number;
    disagreeStatusVsCallback: boolean;
    statusQueryOverride: 'NONE' | 'CAPTURED' | 'FAILED' | 'PENDING';
    forceFailCharge: boolean;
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

export interface SimulatorsAppDeps {
  logger: Logger;
  testControls: TestControlConfig;
  departmentWebhookSecret: string;
  smsRateLimitPerSec: number;
}

export function buildSimulatorsApp(deps: SimulatorsAppDeps) {
  const faultState = createDefaultFaultConfig(deps.smsRateLimitPerSec);
  const paymentOrders = new Map<string, GatewayOrderRecord>();
  const departmentInbox: Array<{ receivedAt: string; verified: boolean; payload: unknown }> = [];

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
    departmentInbox.length = 0;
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

  // Other vendor stubs (expanded in Priority 2/3)
  app.post('/simulators/sms/send', (_req, res) => {
    res.status(202).json({ status: 'queued', mode: 'foundation-stub' });
  });

  app.post('/simulators/whatsapp/send', (_req, res) => {
    res.status(202).json({ status: 'queued', mode: 'foundation-stub' });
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

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
