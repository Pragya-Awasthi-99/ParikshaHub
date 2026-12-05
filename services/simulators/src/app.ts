import { createHmac } from 'node:crypto';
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
    duplicateCallbackCount: number;
    disagreeStatusVsCallback: boolean;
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

export function createDefaultFaultConfig(smsRateLimitPerSec = 100): SimulatorFaultConfig {
  return {
    payment: {
      timeoutFirstAttempt: false,
      duplicateCallbackCount: 1,
      disagreeStatusVsCallback: false,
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
      duplicateCallbackCount: z.number().int().min(1).max(10).optional(),
      disagreeStatusVsCallback: z.boolean().optional(),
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

export interface SimulatorsAppDeps {
  logger: Logger;
  testControls: TestControlConfig;
  departmentWebhookSecret: string;
  smsRateLimitPerSec: number;
}

export function buildSimulatorsApp(deps: SimulatorsAppDeps) {
  const faultState = createDefaultFaultConfig(deps.smsRateLimitPerSec);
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
    departmentInbox.length = 0;
    res.json(faultState);
  });

  // Foundation vendor endpoint stubs
  app.post('/simulators/payment/charge', (_req, res) => {
    res.status(202).json({ status: 'accepted', mode: 'foundation-stub' });
  });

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
