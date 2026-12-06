import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const APP_URL = process.env.APPLICATION_URL ?? 'http://localhost:4001';
const EXAM_URL = process.env.EXAMINATION_URL ?? 'http://localhost:4002';
const TOKEN = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';

async function waitForEligibleApplicant(applicationId: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/by-application/${applicationId}`);
    if (res.status === 200) {
      return (await res.json()) as {
        applicant: { applicationId: string; eligibilityStatus: string; unallocatedReason?: string | null };
        allocation: { centreShiftId: string; seatNumber: number; matchedPreference: number; rollNumber: string } | null;
      };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for EligibleApplicant ${applicationId}`);
}

async function waitForAllocationRun(runId: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/runs/${runId}`);
    if (res.status === 200) {
      const run = (await res.json()) as {
        id: string;
        status: string;
        allocatedCount: number;
        unallocatedCount: number;
        deterministicHash: string | null;
      };
      if (run.status === 'COMPLETED' || run.status === 'FAILED') {
        return run;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for AllocationRun ${runId}`);
}

describe('Scenario 2: Deterministic seat allocation (live stack)', () => {
  it('propagates confirmed applications via events, enforces accessibility & capacity, and yields identical results under repeat and concurrent runs without disturbing existing records', async () => {
    const tag = randomUUID().slice(0, 6).toUpperCase();
    const d1 = `D1S2-${tag}`;
    const d2 = `D2S2-${tag}`;
    const d3 = `D3S2-${tag}`;
    const districtCodes = [d1, d2, d3];

    await fetch(`${APP_URL}/internal/clock/reset`, {
      method: 'POST',
      headers: { 'x-test-control-token': TOKEN },
    });

    // 1. Create two isolated centres in unique districts so manually created records remain untouched:
    // - d1-INT: 2 total seats, 1 ground-floor, 1 scribe
    // - d2-INT: 1 total seat, 0 ground-floor, 0 scribe
    const c1 = await fetch(`${EXAM_URL}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `D01-INT-${tag}`,
        name: 'District 1 Centre',
        districtCode: d1,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 2,
            groundFloorSeats: 1,
            scribeSeats: 1,
          },
        ],
      }),
    });
    expect(c1.status).toBe(201);

    const c2 = await fetch(`${EXAM_URL}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: `D02-INT-${tag}`,
        name: 'District 2 Centre',
        districtCode: d2,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-20T09:00:00.000Z',
            totalSeats: 1,
            groundFloorSeats: 0,
            scribeSeats: 0,
          },
        ],
      }),
    });
    expect(c2.status).toBe(201);

    // 2. Register and confirm 4 candidates end-to-end through application-service -> Outbox -> RabbitMQ -> examination-worker
    const createdApps: Array<{ id: string; label: string }> = [];
    const specs = [
      { label: 'general-early', category: 'GENERAL', gf: false, scribe: false, p: [d1, d2, d3] },
      { label: 'pwd-scribe', category: 'PWD', gf: true, scribe: true, p: [d1, d2, d3] },
      { label: 'general-fallback', category: 'SC', gf: false, scribe: false, p: [d1, d2, d3] },
      { label: 'pwd-overflow', category: 'PWD', gf: true, scribe: false, p: [d1, d2, d3] },
    ] as const;

    for (let i = 0; i < specs.length; i += 1) {
      const s = specs[i]!;
      const candRes = await fetch(`${APP_URL}/api/v1/candidates`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `s2-${tag}-${i}@example.test`,
          phone: `980000000${i}`,
          fullName: `S2 Candidate ${s.label}`,
          dob: '1998-02-10',
          category: s.category,
          requiresGroundFloor: s.gf,
          requiresScribe: s.scribe,
        }),
      });
      expect(candRes.status).toBe(201);
      const cand = (await candRes.json()) as { id: string };

      const appRes = await fetch(`${APP_URL}/api/v1/applications`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          candidateId: cand.id,
          districtPref1: s.p[0],
          districtPref2: s.p[1],
          districtPref3: s.p[2],
        }),
      });
      expect(appRes.status).toBe(201);
      const app = (await appRes.json()) as { id: string; status: string };

      if (app.status !== 'CONFIRMED') {
        const payRes = await fetch(`${APP_URL}/api/v1/applications/${app.id}/payments`, {
          method: 'POST',
          headers: { 'idempotency-key': `s2-pay-${tag}-${i}` },
        });
        expect(payRes.status).toBe(200);
      }
      createdApps.push({ id: app.id, label: s.label });
      // Wait for Outbox -> RabbitMQ -> examination-worker to record EligibleApplicant in exam_db
      await waitForEligibleApplicant(app.id);
    }

    // 3. Verify capacity summary reports exact totals and insufficient cohort capacity (3 seats vs 4 applicants)
    const capRes = await fetch(
      `${EXAM_URL}/api/v1/examination/capacity?districtCodes=${encodeURIComponent(districtCodes.join(','))}`,
    );
    expect(capRes.status).toBe(200);
    const cap = (await capRes.json()) as {
      totals: { totalSeats: number; eligibleApplicants: number; groundFloorSeats: number; groundFloorDemand: number };
      sufficientGlobalCapacity: boolean;
    };
    expect(cap.totals.totalSeats).toBe(3);
    expect(cap.totals.eligibleApplicants).toBe(4);
    expect(cap.sufficientGlobalCapacity).toBe(false);

    // 4. Trigger isolated cohort background allocation Run #1
    const cohortPayload = JSON.stringify({
      districtCodes,
      applicationIds: createdApps.map((a) => a.id),
    });
    const runReq1 = await fetch(`${EXAM_URL}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: cohortPayload,
    });
    expect(runReq1.status).toBe(202);
    const run1Queued = (await runReq1.json()) as { id: string };
    const run1 = await waitForAllocationRun(run1Queued.id);
    expect(run1.status).toBe('COMPLETED');
    expect(run1.allocatedCount).toBe(3);
    expect(run1.unallocatedCount).toBe(1);
    expect(run1.deterministicHash).toBeTruthy();

    // Verify PwD+Scribe got d1, general-fallback got d2 (pref 2), and pwd-overflow is explicitly UNALLOCATED
    const pwdAlloc = await waitForEligibleApplicant(createdApps[1]!.id);
    expect(pwdAlloc.allocation?.matchedPreference).toBe(1);
    const fallbackAlloc = await waitForEligibleApplicant(createdApps[2]!.id);
    expect(fallbackAlloc.allocation?.matchedPreference).toBe(2);
    const unalloc = await waitForEligibleApplicant(createdApps[3]!.id);
    expect(unalloc.allocation).toBeNull();
    expect(unalloc.applicant.eligibilityStatus).toBe('UNALLOCATED');
    expect(unalloc.applicant.unallocatedReason).toBe('INSUFFICIENT_GROUND_FLOOR_SEATS');

    // 5. Repeat allocation (including concurrent triggers) and verify identical deterministicHash
    const concurrentReqs = await Promise.all([
      fetch(`${EXAM_URL}/api/v1/examination/allocations/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: cohortPayload,
      }),
      fetch(`${EXAM_URL}/api/v1/examination/allocations/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: cohortPayload,
      }),
    ]);
    for (const r of concurrentReqs) {
      expect(r.status).toBe(202);
      const body = (await r.json()) as { id: string };
      const done = await waitForAllocationRun(body.id);
      expect(done.status).toBe('COMPLETED');
      expect(done.deterministicHash).toBe(run1.deterministicHash);
      expect(done.allocatedCount).toBe(3);
      expect(done.unallocatedCount).toBe(1);
    }
  });
});
