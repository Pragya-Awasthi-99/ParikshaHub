import { randomUUID } from 'node:crypto';
import type { ScenarioContext, ScenarioResult } from '../runner';
import { jsonFetch, loginStaff } from './eval-helpers';

export async function runScenario3(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S3${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const examBase = ctx.endpoints.examination;
  const appBase = ctx.endpoints.application;
  const ctrlHeaders = {
    'content-type': 'application/json',
    'x-test-control-token': ctx.testControlToken,
    'x-correlation-id': ctx.correlationId,
  };

  const ctrlToken = await loginStaff(appBase, 'controller@parikshahub.test', 'Controller@2026');
  const authHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${ctrlToken}`,
    'x-correlation-id': ctx.correlationId,
  };

  // Three isolated districts:
  // D1 = Primary Centre (900 seats -> will be cancelled)
  // D2 = Backup Relocation Centre (1,100 seats with GF & Scribe preservation)
  // D3 = Control / Unaffected Centre (100 seats -> must remain 100% untouched)
  const d1 = `D1S3-${tag}`;
  const d2 = `D2S3-${tag}`;
  const d3 = `D3S3-${tag}`;

  const [c1, c2, c3] = await Promise.all([
    jsonFetch(`${examBase}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `S3A-${tag}`,
        name: `Primary Cancelled Centre ${tag}`,
        districtCode: d1,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 900,
            groundFloorSeats: 150,
            scribeSeats: 75,
          },
        ],
      }),
    }),
    jsonFetch(`${examBase}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `S3B-${tag}`,
        name: `Reserve Centre ${tag}`,
        districtCode: d2,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 1100,
            groundFloorSeats: 200,
            scribeSeats: 100,
          },
        ],
      }),
    }),
    jsonFetch(`${examBase}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `S3C-${tag}`,
        name: `Unaffected Control Centre ${tag}`,
        districtCode: d3,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 100,
            groundFloorSeats: 20,
            scribeSeats: 10,
          },
        ],
      }),
    }),
  ]);
  checks.push({
    name: 'centres:provisioned-900-primary-reserve-and-unaffected',
    passed: c1.status === 201 && c2.status === 201 && c3.status === 201,
    detail: `HTTP ${c1.status}/${c2.status}/${c3.status}`,
  });

  // Seed 900 affected candidates preferring D1 (fallback D2 -> D3) + 40 unaffected preferring D3
  const baseMs = Date.UTC(2026, 10, 10, 9, 0, 0);
  const affectedApps: Array<{
    applicationId: string;
    candidateId: string;
    requiresGroundFloor: boolean;
    requiresScribe: boolean;
  }> = [];
  const unaffectedApps: Array<{ applicationId: string; candidateId: string }> = [];
  const bulkApplicants: Array<Record<string, unknown>> = [];

  for (let i = 0; i < 900; i += 1) {
    const applicationId = randomUUID();
    const candidateId = randomUUID();
    const requiresGroundFloor = i % 10 === 0; // 90 GF
    const requiresScribe = i % 20 === 0; // 45 Scribe
    affectedApps.push({ applicationId, candidateId, requiresGroundFloor, requiresScribe });
    bulkApplicants.push({
      applicationId,
      applicationNumber: `S3-A-${tag}-${i}`,
      candidateId,
      fullName: `S3 Affected ${i}`,
      dob: '1997-05-10',
      districtPref1: d1,
      districtPref2: d2,
      districtPref3: d3,
      requiresGroundFloor,
      requiresScribe,
      submittedAt: new Date(baseMs + i * 100).toISOString(),
      confirmedAt: new Date(baseMs + i * 100 + 50).toISOString(),
    });
  }

  for (let i = 0; i < 40; i += 1) {
    const applicationId = randomUUID();
    const candidateId = randomUUID();
    unaffectedApps.push({ applicationId, candidateId });
    bulkApplicants.push({
      applicationId,
      applicationNumber: `S3-C-${tag}-${i}`,
      candidateId,
      fullName: `S3 Unaffected ${i}`,
      dob: '1998-06-15',
      districtPref1: d3,
      districtPref2: d2,
      districtPref3: d1,
      requiresGroundFloor: i % 8 === 0,
      requiresScribe: false,
      submittedAt: new Date(baseMs + (900 + i) * 100).toISOString(),
      confirmedAt: new Date(baseMs + (900 + i) * 100 + 50).toISOString(),
    });
  }

  const seedRes = await jsonFetch<{ inserted: number }>(`${examBase}/internal/examination/applicants/bulk`, {
    method: 'POST',
    headers: ctrlHeaders,
    body: JSON.stringify({ applicants: bulkApplicants }),
  });

  const allocReq = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      districtCodes: [d1, d2, d3],
      applicationIds: bulkApplicants.map((a) => a.applicationId),
    }),
  });

  const allocDeadline = Date.now() + 30_000;
  let allocDone = false;
  while (Date.now() < allocDeadline) {
    const r = await jsonFetch<{ status: string; allocatedCount: number }>(
      `${examBase}/api/v1/examination/allocations/runs/${allocReq.body.id}`,
    );
    if (r.status === 200 && r.body.status === 'COMPLETED') {
      allocDone = r.body.allocatedCount === 940;
      break;
    }
    await new Promise((res) => setTimeout(res, 200));
  }

  checks.push({
    name: 'allocation:seeded-900-affected-plus-40-unaffected',
    passed: seedRes.body.inserted === 940 && allocDone,
    detail: `inserted=${seedRes.body.inserted}, allocated=${allocDone}`,
  });

  // Issue initial admit cards for unaffected district D3 first (~40 cards), then D1 (900 cards)
  await jsonFetch(`${examBase}/api/v1/examination/admit-cards/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ districtCode: d3 }),
  });

  const sampleAffected = affectedApps[0]!; // GF + Scribe (first in D1)
  const sampleAffectedPwd = affectedApps[20]!;
  const sampleUnaffected = unaffectedApps[0]!;

  let unaffectedQr = '';
  let unaffectedRollBefore = '';
  const d3Deadline = Date.now() + 30_000;
  while (Date.now() < d3Deadline) {
    const cUnaff = await jsonFetch<{ status: string; qrToken: string; rollNumber: string }>(
      `${examBase}/api/v1/examination/admit-cards/by-application/${sampleUnaffected.applicationId}`,
      { headers: authHeaders },
    );
    if (cUnaff.body.status === 'ISSUED') {
      unaffectedQr = cUnaff.body.qrToken;
      unaffectedRollBefore = cUnaff.body.rollNumber;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  await jsonFetch(`${examBase}/api/v1/examination/admit-cards/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ districtCode: d1 }),
  });

  // Wait until sampleAffected (and its v1 QR token) is ISSUED
  const cardWaitDeadline = Date.now() + 45_000;
  let oldAffectedQr = '';
  let oldAffectedRoll = '';
  while (Date.now() < cardWaitDeadline) {
    const cAff = await jsonFetch<{ status: string; qrToken: string; rollNumber: string }>(
      `${examBase}/api/v1/examination/admit-cards/by-application/${sampleAffected.applicationId}`,
      { headers: authHeaders },
    );
    if (cAff.body.status === 'ISSUED') {
      oldAffectedQr = cAff.body.qrToken;
      oldAffectedRoll = cAff.body.rollNumber;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!oldAffectedQr || !unaffectedQr) {
    throw new Error(`Timed out issuing baseline cards (affected=${Boolean(oldAffectedQr)}, unaff=${Boolean(unaffectedQr)})`);
  }

  // Cancel primary centre S3A (900 candidates) -> reallocate only to reserve district D2 without disturbing D3
  const cancelRes = await jsonFetch<{
    cancellationRun: { id: string };
    reallocatedCount: number;
    unallocatedCount: number;
    reissuedCardsCount: number;
  }>(`${examBase}/api/v1/examination/centres/S3A-${tag}/cancel`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      reason: 'Structural safety inspection 3 days pre-exam',
      targetDistrictCodes: [d1, d2, d3],
    }),
  });

  checks.push({
    name: 'cancellation:900-reallocated-zero-unallocated-reissued',
    passed:
      cancelRes.status === 200 &&
      cancelRes.body.reallocatedCount === 900 &&
      cancelRes.body.unallocatedCount === 0 &&
      cancelRes.body.reissuedCardsCount === 900,
    detail: `reallocated=${cancelRes.body.reallocatedCount}, reissued=${cancelRes.body.reissuedCardsCount}`,
  });

  // Wait until ALL 900 reissued admit cards finish generating (zero gaps, zero queue backlog)
  let newAffectedQr = '';
  let newAffectedRoll = '';
  let pwdReallocatedDistrict = '';
  let reissueIssuedCount = 0;
  const reissueDeadline = Date.now() + 140_000;
  while (Date.now() < reissueDeadline) {
    const [cNew, batchesRes] = await Promise.all([
      jsonFetch<{ status: string; qrToken: string; rollNumber: string; cardVersion: number }>(
        `${examBase}/api/v1/examination/admit-cards/by-application/${sampleAffected.applicationId}`,
        { headers: authHeaders },
      ),
      jsonFetch<{
        items: Array<{ batchType: string; totalCards: number; issuedCount: number; status: string }>;
      }>(`${examBase}/api/v1/examination/admit-cards/batches`),
    ]);
    const reissueBatch = batchesRes.body.items?.find(
      (b) => b.batchType === 'CENTRE_REISSUE' && b.totalCards === 900,
    );
    reissueIssuedCount = reissueBatch?.issuedCount ?? 0;
    if (cNew.body.status === 'ISSUED' && cNew.body.cardVersion === 2 && reissueBatch?.status === 'COMPLETED') {
      newAffectedQr = cNew.body.qrToken;
      newAffectedRoll = cNew.body.rollNumber;
      break;
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  const [oldQrCheck, newQrCheck, unaffQrCheck, unaffCardAfter, pwdAllocAfter, centresAfter] =
    await Promise.all([
      jsonFetch<{ valid: boolean; status: string }>(
        `${examBase}/api/v1/examination/admit-cards/verify/${oldAffectedQr}`,
      ),
      jsonFetch<{ valid: boolean; status: string; centreCode: string }>(
        `${examBase}/api/v1/examination/admit-cards/verify/${newAffectedQr}`,
      ),
      jsonFetch<{ valid: boolean; status: string; rollNumber: string }>(
        `${examBase}/api/v1/examination/admit-cards/verify/${unaffectedQr}`,
      ),
      jsonFetch<{ rollNumber: string; cardVersion: number }>(
        `${examBase}/api/v1/examination/admit-cards/by-application/${sampleUnaffected.applicationId}`,
        { headers: authHeaders },
      ),
      jsonFetch<{
        applicant: { requiresGroundFloor: boolean; requiresScribe: boolean };
        allocation: { centreShift: { centre: { districtCode: string; code: string } } } | null;
      }>(`${examBase}/api/v1/examination/allocations/by-application/${sampleAffectedPwd.applicationId}`),
      jsonFetch<{
        items: Array<{
          code: string;
          shifts: Array<{
            allocatedCount: number;
            totalSeats: number;
            allocatedGroundFloor: number;
            groundFloorSeats: number;
            allocatedScribe: number;
            scribeSeats: number;
          }>;
        }>;
      }>(`${examBase}/api/v1/examination/centres`),
    ]);

  pwdReallocatedDistrict = pwdAllocAfter.body.allocation?.centreShift.centre.districtCode ?? '';
  const reserveCentre = centresAfter.body.items.find((c) => c.code === `S3B-${tag}`);
  const reserveShift = reserveCentre?.shifts[0];
  const unaffectedCentre = centresAfter.body.items.find((c) => c.code === `S3C-${tag}`);

  checks.push({
    name: 'invariants:old-qr-invalid-new-qr-valid-unaffected-untouched-accessibility-met',
    passed:
      Boolean(oldAffectedQr) &&
      oldQrCheck.status === 404 &&
      oldQrCheck.body.valid === false &&
      newQrCheck.status === 200 &&
      newQrCheck.body.valid === true &&
      newQrCheck.body.centreCode === `S3B-${tag}` &&
      newAffectedRoll !== oldAffectedRoll &&
      unaffQrCheck.status === 200 &&
      unaffQrCheck.body.valid === true &&
      unaffCardAfter.body.rollNumber === unaffectedRollBefore &&
      unaffCardAfter.body.cardVersion === 1 &&
      reissueIssuedCount === 900 &&
      pwdReallocatedDistrict === d2 &&
      reserveShift?.allocatedCount === 900 &&
      reserveShift?.allocatedGroundFloor <= reserveShift?.groundFloorSeats &&
      reserveShift?.allocatedScribe <= reserveShift?.scribeSeats &&
      unaffectedCentre?.shifts[0]?.allocatedCount === 40,
    detail: `oldQrValid=${oldQrCheck.body.valid}, newCentre=${newQrCheck.body.centreCode}, unaffRollSame=${unaffCardAfter.body.rollNumber === unaffectedRollBefore}, reserveAllocated=${reserveShift?.allocatedCount}`,
  });

  const cancellationRunId = cancelRes.body.cancellationRun?.id ?? '';
  let notifyUnique = 0;
  let notifyTotalSms = 0;
  let unaffNotifyCount = -1;
  const notifyDeadline = Date.now() + 35_000;
  while (cancellationRunId && Date.now() < notifyDeadline) {
    const [sumRes, unaffNotifyRes] = await Promise.all([
      jsonFetch<{
        uniqueRecipients: number;
        smsSentUnconfirmed: number;
        smsDelivered: number;
        smsFailedFallback: number;
      }>(
        `${ctx.endpoints.notification}/api/v1/notifications/summary?referenceId=${cancellationRunId}&eventType=examination.centre.cancelled`,
        { headers: authHeaders },
      ),
      jsonFetch<{ totalCount: number }>(
        `${ctx.endpoints.notification}/api/v1/notifications/deliveries?referenceId=${cancellationRunId}&candidateId=${sampleUnaffected.candidateId}`,
        { headers: authHeaders },
      ),
    ]);
    notifyUnique = sumRes.body.uniqueRecipients ?? 0;
    notifyTotalSms =
      (sumRes.body.smsSentUnconfirmed ?? 0) +
      (sumRes.body.smsDelivered ?? 0) +
      (sumRes.body.smsFailedFallback ?? 0);
    unaffNotifyCount = unaffNotifyRes.body.totalCount ?? -1;
    if (notifyUnique === 900 && notifyTotalSms === 900) {
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  checks.push({
    name: 'notifications:exactly-900-affected-cancelled-notifications-zero-unaffected',
    passed:
      Boolean(cancellationRunId) &&
      notifyUnique === 900 &&
      notifyTotalSms === 900 &&
      unaffNotifyCount === 0,
    detail: `cancellationRunId=${cancellationRunId}, uniqueRecipients=${notifyUnique}, totalSms=${notifyTotalSms}, unaffNotifyCount=${unaffNotifyCount}`,
  });

  return {
    scenario: '3',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
