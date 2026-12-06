import { randomUUID } from 'node:crypto';
import type { ScenarioContext, ScenarioResult } from '../runner';
import { jsonFetch, loginStaff, sha256Hex } from './eval-helpers';

// Two distinct valid 1x1 PNGs (Photo v1 vs Photo v2) so sha256 visibly differs
const PHOTO_V1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PHOTO_V2_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export async function runScenario5(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S5${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const appBase = ctx.endpoints.application;
  const examBase = ctx.endpoints.examination;
  const ctrlHeaders = {
    'content-type': 'application/json',
    'x-test-control-token': ctx.testControlToken,
    'x-correlation-id': ctx.correlationId,
  };
  const ctrlToken = await loginStaff(appBase, 'controller@parikshahub.test', 'Controller@2026');
  const staffAuth = {
    'content-type': 'application/json',
    authorization: `Bearer ${ctrlToken}`,
    'x-correlation-id': ctx.correlationId,
  };

  const d1 = `D1S5-${tag}`;
  const d2 = `D2S5-${tag}`;
  const d3 = `D3S5-${tag}`;
  await jsonFetch(`${examBase}/api/v1/examination/centres`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code: `C5-${tag}`,
      name: `Priority Card Centre ${tag}`,
      districtCode: d1,
      shifts: [
        {
          shiftCode: 'SHIFT_1',
          startsAt: '2026-12-20T09:00:00.000Z',
          totalSeats: 150,
          groundFloorSeats: 30,
          scribeSeats: 15,
        },
      ],
    }),
  });

  // 1. Register real candidate with Photo v1 -> apply -> confirm -> wait for exam_db sync -> allocate -> issue Card v1
  const regRes = await jsonFetch<{ token: string; candidate: { id: string } }>(
    `${appBase}/api/v1/auth/register`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `s5-${tag.toLowerCase()}@example.test`,
        phone: '9800055555',
        fullName: 'Priya Priority Regeneration',
        dob: '1999-07-04',
        category: 'PWD',
        requiresGroundFloor: true,
        requiresScribe: false,
        password: 'CandPassword@2026',
      }),
    },
  );
  const candToken = regRes.body.token;
  const candId = regRes.body.candidate.id;

  await jsonFetch(`${appBase}/api/v1/candidates/${candId}/photo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${candToken}` },
    body: JSON.stringify({ imageBase64: PHOTO_V1_BASE64 }),
  });

  const appRes = await jsonFetch<{ id: string }>(`${appBase}/api/v1/applications`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${candToken}` },
    body: JSON.stringify({
      candidateId: candId,
      districtPref1: d1,
      districtPref2: d2,
      districtPref3: d3,
    }),
  });
  if (appRes.status !== 201 || !appRes.body.id) {
    throw new Error(`Application submit failed: HTTP ${appRes.status}`);
  }
  const appId = appRes.body.id;

  const syncDeadline = Date.now() + 20_000;
  let synced = false;
  while (Date.now() < syncDeadline) {
    const r = await jsonFetch(`${examBase}/api/v1/examination/allocations/by-application/${appId}`);
    if (r.status === 200) {
      synced = true;
      break;
    }
    await new Promise((res) => setTimeout(res, 200));
  }
  if (!synced) {
    throw new Error(`Timed out syncing EligibleApplicant for ${appId}`);
  }

  const run1 = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ districtCodes: [d1, d2, d3], applicationIds: [appId] }),
  });
  const r1Deadline = Date.now() + 20_000;
  while (Date.now() < r1Deadline) {
    const r = await jsonFetch<{ status: string }>(
      `${examBase}/api/v1/examination/allocations/runs/${run1.body.id}`,
    );
    if (r.body.status === 'COMPLETED') break;
    await new Promise((res) => setTimeout(res, 150));
  }

  // Generate initial v1 card for our candidate
  await jsonFetch(`${examBase}/api/v1/examination/admit-cards/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ districtCode: d1 }),
  });

  let v1QrToken = '';
  let v1PhotoSha = '';
  const v1Deadline = Date.now() + 45_000;
  while (Date.now() < v1Deadline) {
    const card = await jsonFetch<{
      status: string;
      cardVersion: number;
      qrToken: string;
      photoSha256: string;
    }>(`${examBase}/api/v1/examination/admit-cards/by-application/${appId}`, {
      headers: staffAuth,
    });
    if (card.body.status === 'ISSUED') {
      v1QrToken = card.body.qrToken;
      v1PhotoSha = card.body.photoSha256;
      break;
    }
    await new Promise((res) => setTimeout(res, 150));
  }
  if (!v1QrToken) {
    throw new Error('Timed out waiting for baseline v1 admit card');
  }

  const expectedShaV1 = sha256Hex(Buffer.from(PHOTO_V1_BASE64, 'base64'));
  const expectedShaV2 = sha256Hex(Buffer.from(PHOTO_V2_BASE64, 'base64'));
  checks.push({
    name: 'baseline:v1-issued-with-old-photo',
    passed: Boolean(v1QrToken) && v1PhotoSha === expectedShaV1,
    detail: `v1PhotoMatch=${v1PhotoSha === expectedShaV1}`,
  });

  // 2. Seed 120 other allocated candidates into the SAME district and start slow bulk batch (delayMs=100)
  const bulkCount = 120;
  const baseMs = Date.UTC(2026, 10, 15, 10, 0, 0);
  const bulkItems = Array.from({ length: bulkCount }, (_, i) => ({
    applicationId: randomUUID(),
    applicationNumber: `S5-B-${tag}-${i}`,
    candidateId: randomUUID(),
    fullName: `S5 Bulk ${i}`,
    dob: '1998-01-01',
    districtPref1: d1,
    districtPref2: d2,
    districtPref3: d3,
    requiresGroundFloor: false,
    requiresScribe: false,
    submittedAt: new Date(baseMs + i * 1000).toISOString(),
    confirmedAt: new Date(baseMs + i * 1000 + 200).toISOString(),
  }));

  await jsonFetch(`${examBase}/internal/examination/applicants/bulk`, {
    method: 'POST',
    headers: ctrlHeaders,
    body: JSON.stringify({ applicants: bulkItems }),
  });

  const incRun = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ incremental: true }),
  });
  const incDeadline = Date.now() + 20_000;
  while (Date.now() < incDeadline) {
    const r = await jsonFetch<{ status: string }>(
      `${examBase}/api/v1/examination/allocations/runs/${incRun.body.id}`,
    );
    if (r.body.status === 'COMPLETED') break;
    await new Promise((res) => setTimeout(res, 150));
  }

  const bulkGen = await jsonFetch<{ batchRun: { id: string } | null; queuedCount: number }>(
    `${examBase}/api/v1/examination/admit-cards/generate`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ districtCode: d1, delayMs: 100 }),
    },
  );
  const bulkBatchId = bulkGen.body.batchRun?.id ?? '';

  // 3. While bulk batch is actively processing, upload Photo v2 -> triggers automatic Priority 9 regeneration
  await jsonFetch(`${appBase}/api/v1/candidates/${candId}/photo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${candToken}` },
    body: JSON.stringify({ imageBase64: PHOTO_V2_BASE64 }),
  });

  // Poll Candidate A's v2 card AND check how many bulk cards remain PENDING when v2 finishes!
  let v2IssuedBeforeBulkCompleted = false;
  let bulkPendingAtV2Completion = 0;
  let v2QrToken = '';
  let v2PhotoSha = '';

  const priorityDeadline = Date.now() + 25_000;
  while (Date.now() < priorityDeadline) {
    const [candCard, bulkStatus] = await Promise.all([
      jsonFetch<{
        status: string;
        cardVersion: number;
        qrToken: string;
        photoSha256: string;
      }>(`${examBase}/api/v1/examination/admit-cards/by-application/${appId}`, {
        headers: staffAuth,
      }),
      jsonFetch<{ pendingCount: number; status: string }>(
        `${examBase}/api/v1/examination/admit-cards/batches/${bulkBatchId}`,
      ),
    ]);
    if (candCard.body.status === 'ISSUED' && candCard.body.cardVersion === 2) {
      v2QrToken = candCard.body.qrToken;
      v2PhotoSha = candCard.body.photoSha256;
      bulkPendingAtV2Completion = bulkStatus.body.pendingCount;
      v2IssuedBeforeBulkCompleted = bulkStatus.body.pendingCount > 0;
      break;
    }
    await new Promise((res) => setTimeout(res, 120));
  }

  checks.push({
    name: 'priority:v2-regenerated-ahead-of-running-bulk-queue',
    passed: v2IssuedBeforeBulkCompleted && v2PhotoSha === expectedShaV2 && v2PhotoSha !== v1PhotoSha,
    detail: `bulkPendingRemaining=${bulkPendingAtV2Completion}, v2PhotoMatch=${v2PhotoSha === expectedShaV2}`,
  });

  // Wait for bulk queue to drain, verify v1 QR invalid, v2 QR valid, and bulk sample stayed at cardVersion=1
  const drainDeadline = Date.now() + 30_000;
  while (Date.now() < drainDeadline) {
    const b = await jsonFetch<{ status: string }>(
      `${examBase}/api/v1/examination/admit-cards/batches/${bulkBatchId}`,
    );
    if (b.body.status === 'COMPLETED') break;
    await new Promise((res) => setTimeout(res, 250));
  }

  const [oldQr, newQr, otherCard] = await Promise.all([
    jsonFetch<{ valid: boolean; status: string }>(
      `${examBase}/api/v1/examination/admit-cards/verify/${v1QrToken}`,
    ),
    jsonFetch<{ valid: boolean; status: string }>(
      `${examBase}/api/v1/examination/admit-cards/verify/${v2QrToken}`,
    ),
    jsonFetch<{ cardVersion: number }>(
      `${examBase}/api/v1/examination/admit-cards/by-application/${bulkItems[0]!.applicationId}`,
      { headers: staffAuth },
    ),
  ]);

  checks.push({
    name: 'isolation:old-qr-invalid-new-qr-valid-only-target-regenerated',
    passed:
      oldQr.status === 404 &&
      oldQr.body.valid === false &&
      newQr.status === 200 &&
      newQr.body.valid === true &&
      otherCard.body.cardVersion === 1,
    detail: `oldQrStatus=${oldQr.body.status}, newQrValid=${newQr.body.valid}, otherCardVersion=${otherCard.body.cardVersion}`,
  });

  return {
    scenario: '5',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
