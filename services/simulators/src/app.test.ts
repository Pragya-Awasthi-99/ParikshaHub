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

  it('resolves ACTIVE SeatAllocation rows filtered by shiftCode when rollNumbers is omitted', async () => {
    const http = await import('node:http');
    const examServer = http.createServer((req, res) => {
      if (req.url?.startsWith('/api/v1/examination/allocations')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [
              { rollNumber: 'PH26-D01-C201-S1-0001', status: 'ACTIVE', centreShift: { shiftCode: 'SHIFT_1' } },
              { rollNumber: 'PH26-D01-C201-S2-0001', status: 'ACTIVE', centreShift: { shiftCode: 'SHIFT_2' } },
              { rollNumber: 'PH26-D01-C201-S1-0099', status: 'CANCELLED', centreShift: { shiftCode: 'SHIFT_1' } },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    let seenRollNumbers: string[] = [];
    const evalServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (req.url === '/api/v1/evaluation/batches/init') {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ session: { id: 'batch-1' }, resumed: false, duplicateOfBatchId: null, uploadedRollNumbers: [] }));
          return;
        }
        if (req.url === '/api/v1/evaluation/batches/batch-1/sheets') {
          seenRollNumbers.push(body.rollNumber);
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ outcome: 'STORED', deduplicated: false }));
          return;
        }
        if (req.url === '/api/v1/evaluation/batches/batch-1/complete') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'COMPLETED' }));
          return;
        }
        res.writeHead(404).end();
      });
    });

    await new Promise<void>((r) => examServer.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => evalServer.listen(0, '127.0.0.1', r));
    try {
      const examPort = (examServer.address() as { port: number }).port;
      const evalPort = (evalServer.address() as { port: number }).port;
      const app = buildSimulatorsApp({
        logger: createLogger('simulators-test', 'error'),
        departmentWebhookSecret: 'secret',
        smsRateLimitPerSec: 100,
        testControls: { enableTestControls: true, testControlToken: token },
        examinationUrl: `http://127.0.0.1:${examPort}`,
        evaluationUrl: `http://127.0.0.1:${evalPort}`,
      });

      const res = await request(app).post('/simulators/scanning-hub/upload-batch').send({
        hubCode: 'HUB-1',
        batchKey: 'MANUAL-BATCH-001',
        examScope: 'MANUAL-DEMO-01',
        centreCode: 'D01-C201',
        shiftCode: 'SHIFT_1',
      });
      expect(res.status).toBe(200);
      expect(res.body.uploadedRollNumbers).toEqual(['PH26-D01-C201-S1-0001']);
      expect(seenRollNumbers).toEqual(['PH26-D01-C201-S1-0001']);
    } finally {
      examServer.close();
      evalServer.close();
    }
  });

  it('enforces single-refund idempotency and simulated transient refund faults', async () => {
    const app = makeApp();
    await request(app)
      .patch('/internal/faults')
      .set('x-test-control-token', token)
      .send({ payment: { failFirstRefundAttempt: true } });

    const first = await request(app).post('/simulators/payment/refund').send({
      objectionId: 'obj-1',
      merchantRefundRef: 'RFD-OBJ-1',
      candidateId: 'cand-1',
      amountInr: 100,
    });
    expect(first.status).toBe(503);

    const second = await request(app).post('/simulators/payment/refund').send({
      objectionId: 'obj-1',
      merchantRefundRef: 'RFD-OBJ-1',
      candidateId: 'cand-1',
      amountInr: 100,
    });
    expect(second.status).toBe(200);
    expect(second.body.refundCount).toBe(1);
    expect(second.body.idempotentReplay).toBe(false);

    const replay = await request(app).post('/simulators/payment/refund').send({
      objectionId: 'obj-1',
      merchantRefundRef: 'RFD-OBJ-1',
      candidateId: 'cand-1',
      amountInr: 100,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.refundCount).toBe(1);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.gatewayRefundId).toBe(second.body.gatewayRefundId);

    const ledger = await request(app)
      .get('/simulators/payment/refunds?objectionId=obj-1')
      .set('x-test-control-token', token);
    expect(ledger.status).toBe(200);
    expect(ledger.body.totalRefunds).toBe(1);
  });

  it('enforces SMS rate limits (429), silent drops (202 without caller leak), and delayed WhatsApp receipts', async () => {
    const app = makeApp();
    await request(app)
      .patch('/internal/faults')
      .set('x-test-control-token', token)
      .send({ sms: { rateLimitPerSec: 2, silentDropRate: 1 }, whatsapp: { receiptDelayMs: 5 } });

    const sms1 = await request(app).post('/simulators/sms/send').send({
      to: '9876543210',
      message: 'Test 1',
      candidateId: 'cand-1',
    });
    const sms2 = await request(app).post('/simulators/sms/send').send({
      to: '9876543211',
      message: 'Test 2',
      candidateId: 'cand-2',
    });
    const sms3 = await request(app).post('/simulators/sms/send').send({
      to: '9876543212',
      message: 'Test 3',
      candidateId: 'cand-3',
    });
    expect(sms1.status).toBe(202);
    expect(sms1.body.accepted).toBe(true);
    expect(sms2.status).toBe(202);
    expect(sms3.status).toBe(429);

    const receipts = await request(app)
      .post('/simulators/sms/receipts/query')
      .send({ messageIds: [sms1.body.providerMessageId, sms2.body.providerMessageId] });
    expect(receipts.status).toBe(200);
    expect(receipts.body.receipts.map((r: { status: string }) => r.status)).toEqual([
      'PENDING',
      'PENDING',
    ]);

    const wa = await request(app).post('/simulators/whatsapp/send').send({
      to: '9876543210',
      message: 'WhatsApp fallback',
      candidateId: 'cand-1',
    });
    expect(wa.status).toBe(202);
    await new Promise((r) => setTimeout(r, 20));
    const waStatus = await request(app).get(`/simulators/whatsapp/status/${wa.body.providerMessageId}`);
    expect(waStatus.status).toBe(200);
    expect(waStatus.body.status).toBe('DELIVERED');
  });
});
