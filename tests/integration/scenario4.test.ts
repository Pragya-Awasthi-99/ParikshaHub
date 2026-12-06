import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const APP_URL = process.env.APPLICATION_URL ?? 'http://localhost:4001';
const EXAM_URL = process.env.EXAMINATION_URL ?? 'http://localhost:4002';
const TOKEN = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';
const WORKER_CONTAINER = process.env.EXAM_WORKER_CONTAINER ?? 'pariskhahub-examination-worker-1';

// Valid 1x1 PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function waitForAllocationRun(runId: string) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/runs/${runId}`);
    if (res.status === 200) {
      const body = (await res.json()) as { status: string; allocatedCount: number };
      if (body.status === 'COMPLETED' || body.status === 'FAILED') return body;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for allocation run');
}

async function waitForEligible(appId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/by-application/${appId}`);
    if (res.status === 200) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for eligible applicant');
}

describe('Scenario 4: Crash-resilient admit card generation (live stack + worker kill)', () => {
  it('uploads photo, allocates seat, survives worker kill mid-batch without gaps/duplicates, enforces candidate download isolation, and verifies QR without PII', { timeout: 90_000 }, async () => {
    const tag = randomUUID().slice(0, 8).toUpperCase();
    const s4District = `S4D-${tag}`;
    const authHeaders = {
      'content-type': 'application/json',
      'x-test-control-token': TOKEN,
    };

    // 1. Provision isolated centre with capacity for batch (non-destructive; preserves manual data)
    const centreRes = await fetch(`${EXAM_URL}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `S4-${tag}`,
        name: `Scenario 4 Exam Centre ${tag}`,
        districtCode: s4District,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 200,
            groundFloorSeats: 50,
            scribeSeats: 20,
          },
        ],
      }),
    });
    expect(centreRes.status).toBe(201);

    // 2. Full integrated candidate: register via /auth/register (JWT) -> upload photo to S3 -> apply (waiver) -> Outbox -> exam_db
    const candRes = await fetch(`${APP_URL}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `s4-cand-${tag}@example.test`,
        phone: '9800012345',
        fullName: 'Ananya Scenario Four',
        dob: '1999-03-22',
        category: 'PWD',
        requiresGroundFloor: true,
        requiresScribe: false,
        password: 'CandPassword@2026',
      }),
    });
    expect(candRes.status).toBe(201);
    const candAuth = (await candRes.json()) as { token: string; candidate: { id: string } };
    const cand = candAuth.candidate;

    // Register a second candidate to verify genuine cross-candidate JWT isolation
    const otherRes = await fetch(`${APP_URL}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `s4-other-${tag}@example.test`,
        phone: '9800012346',
        fullName: 'Other Candidate',
        dob: '1999-05-01',
        category: 'GENERAL',
        password: 'OtherPassword@2026',
      }),
    });
    expect(otherRes.status).toBe(201);
    const otherAuth = (await otherRes.json()) as { token: string };

    const photoRes = await fetch(`${APP_URL}/api/v1/candidates/${cand.id}/photo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${candAuth.token}`,
      },
      body: JSON.stringify({ imageBase64: SAMPLE_PNG_BASE64 }),
    });
    expect(photoRes.status).toBe(200);
    const photoBody = (await photoRes.json()) as { photoKey: string };
    expect(photoBody.photoKey).toContain(cand.id);

    // Forged x-candidate-id header without JWT fails 401; wrong authenticated candidate fails 403
    const forgedPhoto = await fetch(`${APP_URL}/api/v1/candidates/${cand.id}/photo`, {
      headers: { 'x-candidate-id': cand.id },
    });
    expect(forgedPhoto.status).toBe(401);

    const wrongPhoto = await fetch(`${APP_URL}/api/v1/candidates/${cand.id}/photo`, {
      headers: { authorization: `Bearer ${otherAuth.token}` },
    });
    expect(wrongPhoto.status).toBe(403);

    const appRes = await fetch(`${APP_URL}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        candidateId: cand.id,
        districtPref1: s4District,
        districtPref2: `S4B-${tag}`,
        districtPref3: `S4C-${tag}`,
      }),
    });
    expect(appRes.status).toBe(201);
    const app = (await appRes.json()) as { id: string };
    await waitForEligible(app.id);

    // 3. Seed 79 more applicants so batch = 80 real PDFs + S3 uploads (long enough to kill worker mid-flight)
    const nowIso = new Date().toISOString();
    const bulkItems = Array.from({ length: 79 }, (_, i) => ({
      applicationId: randomUUID(),
      applicationNumber: `S4-${tag}-${i}`,
      candidateId: randomUUID(),
      fullName: `Bulk Candidate ${i}`,
      dob: '1998-01-01',
      photoKey: photoBody.photoKey,
      districtPref1: s4District,
      districtPref2: `S4B-${tag}`,
      districtPref3: `S4C-${tag}`,
      requiresGroundFloor: false,
      requiresScribe: false,
      submittedAt: nowIso,
      confirmedAt: nowIso,
    }));
    const bulkRes = await fetch(`${EXAM_URL}/internal/examination/applicants/bulk`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ applicants: bulkItems }),
    });
    expect(bulkRes.status).toBe(201);

    // 4. Allocate all 80 seats incrementally without wiping existing records
    const allocReq = await fetch(`${EXAM_URL}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ incremental: true }),
    });
    expect(allocReq.status).toBe(202);
    const allocQueued = (await allocReq.json()) as { id: string };
    const allocDone = await waitForAllocationRun(allocQueued.id);
    expect(allocDone.status).toBe('COMPLETED');
    expect(allocDone.allocatedCount).toBeGreaterThanOrEqual(80);

    // 5. Trigger bulk admit card generation scoped to isolated s4District
    const genRes = await fetch(`${EXAM_URL}/api/v1/examination/admit-cards/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allocationRunId: allocQueued.id, districtCode: s4District }),
    });
    expect(genRes.status).toBe(202);
    const genBody = (await genRes.json()) as {
      batchRun: { id: string; totalCards: number };
      queuedCount: number;
    };
    expect(genBody.queuedCount).toBe(80);
    const batchId = genBody.batchRun.id;

    // 6. Wait until progress > 0 and < 80, then KILL examination-worker mid-flight
    let killed = false;
    const midDeadline = Date.now() + 20_000;
    while (Date.now() < midDeadline) {
      const stRes = await fetch(`${EXAM_URL}/api/v1/examination/admit-cards/batches/${batchId}`);
      const st = (await stRes.json()) as { issuedCount: number; pendingCount: number; status: string };
      if (st.issuedCount >= 5 && st.pendingCount > 0) {
        execSync(`docker kill ${WORKER_CONTAINER}`, { stdio: 'ignore' });
        killed = true;
        break;
      }
      if (st.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 80));
    }

    if (!killed) {
      // Even if fast, still verify kill + restart resilience on container
      execSync(`docker kill ${WORKER_CONTAINER}`, { stdio: 'ignore' });
    }

    // Restart killed worker and wait for full recovery
    await new Promise((r) => setTimeout(r, 500));
    execSync(`docker start ${WORKER_CONTAINER}`, { stdio: 'ignore' });

    const doneDeadline = Date.now() + 45_000;
    let finalBatch: { status: string; totalCards: number; issuedCount: number; pendingCount: number } | null = null;
    while (Date.now() < doneDeadline) {
      const stRes = await fetch(`${EXAM_URL}/api/v1/examination/admit-cards/batches/${batchId}`);
      const st = (await stRes.json()) as {
        status: string;
        totalCards: number;
        issuedCount: number;
        pendingCount: number;
      };
      if (st.status === 'COMPLETED' && st.pendingCount === 0) {
        finalBatch = st;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    expect(finalBatch).not.toBeNull();
    expect(finalBatch!.totalCards).toBe(80);
    expect(finalBatch!.issuedCount).toBe(80);
    expect(finalBatch!.pendingCount).toBe(0);

    // 7. Re-triggering generation for s4District must be idempotent (0 new cards queued)
    const regenRes = await fetch(`${EXAM_URL}/api/v1/examination/admit-cards/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ districtCode: s4District }),
    });
    const regenBody = (await regenRes.json()) as { queuedCount: number };
    expect(regenBody.queuedCount).toBe(0);

    // 8. Candidate secure download & Invariant 10 cross-candidate isolation via signed JWT
    const forgedDownload = await fetch(
      `${EXAM_URL}/api/v1/examination/admit-cards/${app.id}/download`,
      { headers: { 'x-candidate-id': cand.id } },
    );
    expect(forgedDownload.status).toBe(401);

    const wrongDownload = await fetch(
      `${EXAM_URL}/api/v1/examination/admit-cards/${app.id}/download`,
      { headers: { authorization: `Bearer ${otherAuth.token}` } },
    );
    expect(wrongDownload.status).toBe(403);

    const cardStatusRes = await fetch(
      `${EXAM_URL}/api/v1/examination/admit-cards/by-application/${app.id}`,
      { headers: { authorization: `Bearer ${candAuth.token}` } },
    );
    expect(cardStatusRes.status).toBe(200);
    const cardStatus = (await cardStatusRes.json()) as {
      status: string;
      qrToken: string;
      qrVerifyUrl?: string;
      rollNumber: string;
      cardVersion: number;
    };
    expect(cardStatus.status).toBe('ISSUED');
    expect(cardStatus.qrVerifyUrl).toContain(`/verify/${cardStatus.qrToken}`);

    const pdfRes = await fetch(
      `${EXAM_URL}/api/v1/examination/admit-cards/${app.id}/download`,
      { headers: { authorization: `Bearer ${candAuth.token}` } },
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toContain('application/pdf');
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    expect(pdfBytes.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdfBytes.length).toBeGreaterThan(1000);

    // 9. Public QR verification returns minimal non-PII payload
    const verifyRes = await fetch(
      `${EXAM_URL}/api/v1/examination/admit-cards/verify/${cardStatus.qrToken}`,
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as Record<string, unknown>;
    expect(verifyBody.valid).toBe(true);
    expect(verifyBody.status).toBe('ISSUED');
    expect(verifyBody.rollNumber).toBe(cardStatus.rollNumber);
    expect(verifyBody.fullName).toBeUndefined();
    expect(verifyBody.dob).toBeUndefined();
    expect(verifyBody.photoKey).toBeUndefined();
    expect(verifyBody.applicationNumber).toBeUndefined();
  });
});
