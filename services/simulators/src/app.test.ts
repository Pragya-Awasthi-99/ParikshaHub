import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '@parikshahub/shared';
import { buildSimulatorsApp } from './app';

describe('simulators foundation and payment gateway', () => {
  const token = 'sim-test-token-123';

  function makeApp() {
    const logger = createLogger('simulators-test', 'error');
    return buildSimulatorsApp({
      logger,
      departmentWebhookSecret: 'secret',
      smsRateLimitPerSec: 100,
      testControls: { enableTestControls: true, testControlToken: token },
    });
  }

  it('gates fault-injection endpoints behind authorized test controls', async () => {
    const app = makeApp();
    const unauth = await request(app).get('/internal/faults');
    expect(unauth.status).toBe(401);

    const auth = await request(app).get('/internal/faults').set('x-test-control-token', token);
    expect(auth.status).toBe(200);
    expect(auth.body.sms.rateLimitPerSec).toBe(100);
  });

  it('simulates timeout on first attempt, idempotent order ledger, and status disagreement', async () => {
    const app = makeApp();

    const patchRes = await request(app)
      .patch('/internal/faults')
      .set('x-test-control-token', token)
      .send({
        payment: {
          timeoutFirstAttempt: true,
          timeoutDelayMs: 10,
          timeoutResponseCode: 504,
          disagreeStatusVsCallback: true,
        },
      });
    expect(patchRes.status).toBe(200);

    const first = await request(app).post('/simulators/payment/charge').send({
      merchantTxnRef: 'TXN-SIM-1',
      applicationId: 'app-1',
      amountInr: 500,
    });
    expect(first.status).toBe(504);

    // Gateway captured internally once, and status query disagrees when flag is set
    const statusRes = await request(app).get('/simulators/payment/status/TXN-SIM-1');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.actualStatus).toBe('CAPTURED');
    expect(statusRes.body.status).toBe('FAILED');
    expect(statusRes.body.captureCount).toBe(1);

    const ledgerRes = await request(app)
      .get('/simulators/payment/ledger?applicationId=app-1')
      .set('x-test-control-token', token);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.totalCaptures).toBe(1);
  });
});
