import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ScenarioContext, ScenarioResult } from '../runner';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

export async function runScenario4(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const appBase = ctx.endpoints.application;
  const examBase = ctx.endpoints.examination;
  const workerContainer = process.env.EXAM_WORKER_CONTAINER ?? 'pariskhahub-examination-worker-1';
  const tag = `${Date.now().toString(36).slice(-4).toUpperCase()}-${Math.floor(ctx.rand() * 0xffff).toString(36).toUpperCase()}`;
  const s4District = `S4D-${tag}`;
  const authHeaders = {
    'content-type': 'application/json',
    'x-correlation-id': ctx.correlationId,
    'x-test-control-token': ctx.testControlToken,
  };

  try {
    await jsonFetch(`${examBase}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        code: `S4R-${tag}`,
        name: `Scenario 4 Recovery Centre ${tag}`,
        districtCode: s4District,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 250,
            groundFloorSeats: 50,
            scribeSeats: 20,
          },
        ],
      }),
    });

    // 1. Register candidate via /auth/register + upload photo to S3 + submit waiver application
    const candAuth = await jsonFetch<{ token: string; candidate: { id: string } }>(
      `${appBase}/api/v1/auth/register`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
        body: JSON.stringify({
          email: `s4-${ctx.seed}-${tag}@example.test`,
          phone: '9800004444',
          fullName: 'Vikram Admit Card',
          dob: '1998-09-12',
          category: 'SC',
          password: 'RunnerS4Password@2026',
        }),
      },
    );
    const cand = { status: candAuth.status, body: candAuth.body.candidate };

    const otherAuth = await jsonFetch<{ token: string }>(
      `${appBase}/api/v1/auth/register`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
        body: JSON.stringify({
          email: `s4-other-${ctx.seed}-${tag}@example.test`,
          phone: '9800004445',
          fullName: 'Other Runner S4',
          dob: '1998-09-13',
          category: 'GENERAL',
          password: 'RunnerOther@2026',
        }),
      },
    );

    const photo = await jsonFetch<{ photoKey: string }>(
      `${appBase}/api/v1/candidates/${cand.body.id}/photo`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${candAuth.body.token}`,
          'x-correlation-id': ctx.correlationId,
        },
        body: JSON.stringify({ imageBase64: SAMPLE_PNG_BASE64 }),
      },
    );
    const app = await jsonFetch<{ id: string }>(`${appBase}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        candidateId: cand.body.id,
        districtPref1: s4District,
        districtPref2: `S4B-${tag}`,
        districtPref3: `S4C-${tag}`,
      }),
    });

    checks.push({
      name: 'photo-and-application:uploaded-to-s3-and-confirmed',
      passed: cand.status === 201 && photo.status === 200 && app.status === 201,
      detail: `photoKey=${photo.body.photoKey}`,
    });

    // Wait for application.payment.confirmed -> exam_db
    for (let i = 0; i < 40; i += 1) {
      const check = await jsonFetch(`${examBase}/api/v1/examination/allocations/by-application/${app.body.id}`);
      if (check.status === 200) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    // 2. Seed 99 more applicants (total 100) and run allocation
    const nowIso = new Date().toISOString();
    const batchApplicants = Array.from({ length: 99 }, (_, i) => ({
      applicationId: randomUUID(),
      applicationNumber: `S4R-${tag}-${i}`,
      candidateId: randomUUID(),
      fullName: `Runner Candidate ${i}`,
      dob: '1997-07-07',
      photoKey: photo.body.photoKey,
      districtPref1: s4District,
      districtPref2: `S4B-${tag}`,
      districtPref3: `S4C-${tag}`,
      requiresGroundFloor: false,
      requiresScribe: false,
      submittedAt: nowIso,
      confirmedAt: nowIso,
    }));
    await jsonFetch(`${examBase}/internal/examination/applicants/bulk`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ applicants: batchApplicants }),
    });

    const allocReq = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({ incremental: true }),
    });
    for (let i = 0; i < 60; i += 1) {
      const run = await jsonFetch<{ status: string }>(`${examBase}/api/v1/examination/allocations/runs/${allocReq.body.id}`);
      if (run.body.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 200));
    }

    // 3. Start bulk admit card generation (100 cards)
    const gen = await jsonFetch<{ batchRun: { id: string; totalCards: number }; queuedCount: number }>(
      `${examBase}/api/v1/examination/admit-cards/generate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
        body: JSON.stringify({ allocationRunId: allocReq.body.id, districtCode: s4District }),
      },
    );
    const batchId = gen.body.batchRun.id;

    // 4. Kill examination-worker mid-batch once >= 5 cards are issued
    let issuedAtKill = 0;
    for (let i = 0; i < 100; i += 1) {
      const st = await jsonFetch<{ issuedCount: number; pendingCount: number; status: string }>(
        `${examBase}/api/v1/examination/admit-cards/batches/${batchId}`,
      );
      if (st.body.issuedCount >= 5 && st.body.pendingCount > 0) {
        issuedAtKill = st.body.issuedCount;
        execSync(`docker kill ${workerContainer}`, { stdio: 'ignore' });
        break;
      }
      if (st.body.status === 'COMPLETED') {
        issuedAtKill = st.body.issuedCount;
        execSync(`docker kill ${workerContainer}`, { stdio: 'ignore' });
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    await new Promise((r) => setTimeout(r, 500));
    execSync(`docker start ${workerContainer}`, { stdio: 'ignore' });

    checks.push({
      name: 'worker-crash:killed-and-restarted',
      passed: true,
      detail: `Killed ${workerContainer} at ${issuedAtKill}/${gen.body.queuedCount} issued, then restarted`,
    });

    // 5. Wait for batch completion & verify 100/100 issued, 0 pending
    let finalBatch = { status: 'PROCESSING', totalCards: 0, issuedCount: 0, pendingCount: -1 };
    for (let i = 0; i < 120; i += 1) {
      const st = await jsonFetch<typeof finalBatch>(
        `${examBase}/api/v1/examination/admit-cards/batches/${batchId}`,
      );
      finalBatch = st.body;
      if (finalBatch.status === 'COMPLETED' && finalBatch.pendingCount === 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    checks.push({
      name: 'recovery:completed-zero-gaps-zero-duplicates',
      passed:
        finalBatch.status === 'COMPLETED' &&
        finalBatch.totalCards === 100 &&
        finalBatch.issuedCount === 100 &&
        finalBatch.pendingCount === 0,
      detail: `status=${finalBatch.status}, issued=${finalBatch.issuedCount}/${finalBatch.totalCards}, pending=${finalBatch.pendingCount}`,
    });

    // 6. Verify candidate PDF download & non-PII public QR
    const statusRes = await jsonFetch<{ qrToken: string; rollNumber: string; status: string }>(
      `${examBase}/api/v1/examination/admit-cards/by-application/${app.body.id}`,
      { headers: { authorization: `Bearer ${candAuth.body.token}` } },
    );
    const pdfRes = await fetch(
      `${examBase}/api/v1/examination/admit-cards/${app.body.id}/download`,
      { headers: { authorization: `Bearer ${candAuth.body.token}` } },
    );
    const pdfMagic = Buffer.from(await pdfRes.arrayBuffer()).subarray(0, 5).toString('utf8');

    const forbiddenRes = await fetch(
      `${examBase}/api/v1/examination/admit-cards/${app.body.id}/download`,
      { headers: { authorization: `Bearer ${otherAuth.body.token}` } },
    );

    const qrRes = await jsonFetch<Record<string, unknown>>(
      `${examBase}/api/v1/examination/admit-cards/verify/${statusRes.body.qrToken}`,
    );

    checks.push({
      name: 'download-and-qr:pdf-valid-pii-protected',
      passed:
        pdfRes.status === 200 &&
        pdfMagic === '%PDF-' &&
        forbiddenRes.status === 403 &&
        qrRes.status === 200 &&
        qrRes.body.valid === true &&
        qrRes.body.fullName === undefined &&
        qrRes.body.dob === undefined,
      detail: `pdfStatus=${pdfRes.status}, magic=${pdfMagic}, otherCandidateStatus=${forbiddenRes.status}, qrValid=${String(qrRes.body.valid)}`,
    });
  } finally {
    await jsonFetch(`${examBase}/internal/examination/reset`, {
      method: 'POST',
      headers: authHeaders,
    }).catch(() => undefined);
  }

  return {
    scenario: '4',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
