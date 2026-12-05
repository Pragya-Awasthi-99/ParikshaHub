import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '@parikshahub/shared';
import { buildSimulatorsApp } from './app';
import { computeBatchManifestSha256, generateDeterministicSheetPng } from './scanning-hub';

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

  it('generates deterministic valid PNG answer sheets and supports scanningHub fault config', async () => {
    const first = generateDeterministicSheetPng({
      rollNumber: '2026-CENTRE01-0001',
      centreCode: 'CENTRE01',
      shiftCode: 'SHIFT-1',
      sequenceNo: 1,
      seed: 42,
    });
    const second = generateDeterministicSheetPng({
      rollNumber: '2026-CENTRE01-0001',
      centreCode: 'CENTRE01',
      shiftCode: 'SHIFT-1',
      sequenceNo: 1,
      seed: 42,
    });
    const different = generateDeterministicSheetPng({
      rollNumber: '2026-CENTRE01-0002',
      centreCode: 'CENTRE01',
      shiftCode: 'SHIFT-1',
      sequenceNo: 2,
      seed: 42,
    });

    // Valid PNG magic bytes
    expect(first.buffer.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(first.sha256).toBe(second.sha256);
    expect(first.sha256).not.toBe(different.sha256);

    const manifest1 = computeBatchManifestSha256([
      { rollNumber: 'R2', sha256: different.sha256 },
      { rollNumber: 'R1', sha256: first.sha256 },
    ]);
    const manifest2 = computeBatchManifestSha256([
      { rollNumber: 'R1', sha256: first.sha256 },
      { rollNumber: 'R2', sha256: different.sha256 },
    ]);
    expect(manifest1).toBe(manifest2);

    const app = makeApp();
    const patch = await request(app)
      .patch('/internal/faults')
      .set('x-test-control-token', token)
      .send({
        scanningHub: {
          abortAfterSheets: 2,
          abortUploadAfterChunks: 3,
          simulateChunkDrop: true,
        },
      });
    expect(patch.status).toBe(200);
    expect(patch.body.scanningHub.abortAfterSheets).toBe(2);
    expect(patch.body.scanningHub.abortUploadAfterChunks).toBe(3);
    expect(patch.body.scanningHub.simulateChunkDrop).toBe(true);
  });
});
