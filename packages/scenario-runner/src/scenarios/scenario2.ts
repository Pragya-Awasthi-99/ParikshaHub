import { randomUUID } from 'node:crypto';
import type { ScenarioContext, ScenarioResult } from '../runner';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

async function pollRun(examUrl: string, runId: string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const res = await jsonFetch<{
      id: string;
      status: string;
      allocatedCount: number;
      unallocatedCount: number;
      deterministicHash: string | null;
      durationMs: number | null;
    }>(`${examUrl}/api/v1/examination/allocations/runs/${runId}`);
    if (res.status === 200 && (res.body.status === 'COMPLETED' || res.body.status === 'FAILED')) {
      return res.body;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`AllocationRun ${runId} timed out`);
}

export async function runScenario2(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const examBase = ctx.endpoints.examination;
  const tag = Math.floor(ctx.rand() * 1_000_000).toString(36);
  const authHeaders = {
    'content-type': 'application/json',
    'x-correlation-id': ctx.correlationId,
    'x-test-control-token': ctx.testControlToken,
  };

  try {
    // 1. Reset exam_db scenario state
    const reset = await jsonFetch<{ reset: boolean }>(`${examBase}/internal/examination/reset`, {
      method: 'POST',
      headers: authHeaders,
    });
    checks.push({
      name: 'examination:state-reset',
      passed: reset.status === 200 && reset.body.reset === true,
      detail: `HTTP ${reset.status}`,
    });

    // 2. Provision 6 centres across 3 districts (D01, D02, D03) with 3 shifts each
    const districts = ['D01', 'D02', 'D03'];
    let totalProvisionedSeats = 0;
    for (const d of districts) {
      for (let idx = 1; idx <= 2; idx += 1) {
        const seats = 200 + idx * 50; // 250 and 300 per shift
        const gf = Math.floor(seats * 0.2);
        const scribe = Math.floor(seats * 0.1);
        totalProvisionedSeats += seats * 3;
        const created = await jsonFetch(`${examBase}/api/v1/examination/centres`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
          body: JSON.stringify({
            code: `${d}-S2-${tag}-${idx}`,
            name: `${d} Centre ${idx}`,
            districtCode: d,
            shifts: [
              {
                shiftCode: 'SHIFT_1',
                startsAt: '2026-12-20T09:00:00.000Z',
                totalSeats: seats,
                groundFloorSeats: gf,
                scribeSeats: scribe,
              },
              {
                shiftCode: 'SHIFT_2',
                startsAt: '2026-12-20T14:00:00.000Z',
                totalSeats: seats,
                groundFloorSeats: gf,
                scribeSeats: scribe,
              },
              {
                shiftCode: 'SHIFT_3',
                startsAt: '2026-12-21T09:00:00.000Z',
                totalSeats: seats,
                groundFloorSeats: gf,
                scribeSeats: scribe,
              },
            ],
          }),
        });
        if (created.status !== 201) {
          throw new Error(`Failed creating centre: HTTP ${created.status}`);
        }
      }
    }
    checks.push({
      name: 'centres:provisioned-6-centres-18-shifts',
      passed: totalProvisionedSeats === 4950,
      detail: `totalSeats=${totalProvisionedSeats}`,
    });

    // 3. Seed 3,000 deterministic confirmed applicants across D01..D03 (with ground-floor & scribe needs)
    const applicantCount = 3000;
    const baseTime = Date.UTC(2026, 10, 5, 10, 0, 0);
    const items = Array.from({ length: applicantCount }, (_, i) => {
      const p1 = districts[Math.floor(ctx.rand() * districts.length)]!;
      const others = districts.filter((d) => d !== p1);
      return {
        applicationId: randomUUID(),
        applicationNumber: `S2-${ctx.seed}-${tag}-${i}`,
        candidateId: randomUUID(),
        districtPref1: p1,
        districtPref2: others[0]!,
        districtPref3: others[1]!,
        requiresGroundFloor: i % 25 === 0, // 120 applicants
        requiresScribe: i % 50 === 0, // 60 applicants
        submittedAt: new Date(baseTime + i * 1000).toISOString(),
        confirmedAt: new Date(baseTime + i * 1000 + 500).toISOString(),
      };
    });

    const seeded = await jsonFetch<{ inserted: number }>(
      `${examBase}/internal/examination/applicants/bulk`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ applicants: items }),
      },
    );
    checks.push({
      name: 'applicants:seeded-3000-confirmed',
      passed: seeded.status === 201 && seeded.body.inserted === applicantCount,
      detail: `inserted=${seeded.body.inserted}`,
    });

    // 4. Trigger Run #1 via background worker
    const runReq1 = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'x-correlation-id': ctx.correlationId },
    });
    const run1 = await pollRun(examBase, runReq1.body.id);
    checks.push({
      name: 'allocation:run-1-completed-zero-unallocated',
      passed:
        run1.status === 'COMPLETED' &&
        run1.allocatedCount === applicantCount &&
        run1.unallocatedCount === 0 &&
        Boolean(run1.deterministicHash),
      detail: `allocated=${run1.allocatedCount}, unallocated=${run1.unallocatedCount}, hash=${run1.deterministicHash?.slice(0, 12)}, ms=${run1.durationMs}`,
    });

    // 5. Verify no centre shift is overfilled & accessibility bounds hold
    const centresRes = await jsonFetch<{
      items: Array<{
        code: string;
        shifts: Array<{
          shiftCode: string;
          totalSeats: number;
          groundFloorSeats: number;
          scribeSeats: number;
          allocatedCount: number;
          allocatedGroundFloor: number;
          allocatedScribe: number;
        }>;
      }>;
    }>(`${examBase}/api/v1/examination/centres`);

    let overfilled = false;
    let totalAllocatedAcrossShifts = 0;
    for (const c of centresRes.body.items) {
      for (const s of c.shifts) {
        totalAllocatedAcrossShifts += s.allocatedCount;
        if (
          s.allocatedCount > s.totalSeats ||
          s.allocatedGroundFloor > s.groundFloorSeats ||
          s.allocatedScribe > s.scribeSeats
        ) {
          overfilled = true;
        }
      }
    }
    checks.push({
      name: 'invariants-2-3:no-overfill-and-exact-seat-sum',
      passed: !overfilled && totalAllocatedAcrossShifts === applicantCount,
      detail: `overfilled=${overfilled}, sumAllocated=${totalAllocatedAcrossShifts}`,
    });

    // 6. Trigger Run #2 and assert identical deterministicHash
    const runReq2 = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'x-correlation-id': ctx.correlationId },
    });
    const run2 = await pollRun(examBase, runReq2.body.id);
    checks.push({
      name: 'invariant-3:repeat-run-identical-hash',
      passed:
        run2.status === 'COMPLETED' &&
        run2.deterministicHash === run1.deterministicHash &&
        run2.allocatedCount === run1.allocatedCount,
      detail: `hash1=${run1.deterministicHash?.slice(0, 12)}, hash2=${run2.deterministicHash?.slice(0, 12)}`,
    });
  } finally {
    await jsonFetch(`${examBase}/internal/examination/reset`, {
      method: 'POST',
      headers: authHeaders,
    }).catch(() => undefined);
  }

  return {
    scenario: '2',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
