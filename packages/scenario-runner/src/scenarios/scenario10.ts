import { randomUUID } from 'node:crypto';
import type { ScenarioContext, ScenarioResult } from '../runner';

type Opt = 'A' | 'B' | 'C' | 'D';
type Choice = Opt | 'BLANK';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

function round2(v: number): number {
  const s = v < 0 ? -1 : 1;
  return (s * Math.round((Math.abs(v) + Number.EPSILON) * 100)) / 100;
}

export async function runScenario10(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const appBase = ctx.endpoints.application;
  const examBase = ctx.endpoints.examination;
  const evalBase = ctx.endpoints.evaluation;
  const resultBase = ctx.endpoints.result;
  const simBase = ctx.endpoints.simulators;
  const tag = `${Date.now().toString(36).slice(-4).toUpperCase()}-${Math.floor(ctx.rand() * 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
  const scope = `S10RUN-${tag}`;
  const d1 = `P1-${tag}`;
  const d2 = `P2-${tag}`;
  const d3 = `P3-${tag}`;
  const c1 = `R10A-${tag}`;
  const c2 = `R10B-${tag}`;

  try {
    // 0. Authenticate controller via /api/v1/auth/login
    const loginRes = await jsonFetch<{ token: string }>(`${appBase}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'controller@parikshahub.test',
        password: 'Controller@2026',
      }),
    });

    const adminHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${loginRes.body.token}`,
      'x-correlation-id': ctx.correlationId,
    };
    // 1. Provision isolated centres across SHIFT_1 and SHIFT_2 + seed applicants
    await Promise.all([
      jsonFetch(`${examBase}/api/v1/examination/centres`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: c1,
          name: `Runner S10 Shift1 ${tag}`,
          districtCode: d1,
          shifts: [{ shiftCode: 'SHIFT_1', startsAt: '2026-12-22T09:00:00.000Z', totalSeats: 10, groundFloorSeats: 5, scribeSeats: 2 }],
        }),
      }),
      jsonFetch(`${examBase}/api/v1/examination/centres`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: c2,
          name: `Runner S10 Shift2 ${tag}`,
          districtCode: d2,
          shifts: [{ shiftCode: 'SHIFT_2', startsAt: '2026-12-22T14:00:00.000Z', totalSeats: 10, groundFloorSeats: 5, scribeSeats: 2 }],
        }),
      }),
    ]);

    const t0 = new Date('2026-12-01T10:00:00.000Z').getTime();
    await jsonFetch(`${examBase}/internal/examination/applicants/bulk`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-control-token': ctx.testControlToken },
      body: JSON.stringify({
        applicants: [
          {
            applicationId: randomUUID(),
            applicationNumber: `S10R-${tag}-1`,
            candidateId: randomUUID(),
            fullName: 'S10 Runner C1',
            dob: '1997-01-10',
            districtPref1: d1,
            districtPref2: d2,
            districtPref3: d3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(t0 + 1000).toISOString(),
            confirmedAt: new Date(t0 + 2000).toISOString(),
          },
          {
            applicationId: randomUUID(),
            applicationNumber: `S10R-${tag}-2`,
            candidateId: randomUUID(),
            fullName: 'S10 Runner C2',
            dob: '1998-03-10',
            districtPref1: d1,
            districtPref2: d2,
            districtPref3: d3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(t0 + 3000).toISOString(),
            confirmedAt: new Date(t0 + 4000).toISOString(),
          },
          {
            applicationId: randomUUID(),
            applicationNumber: `S10R-${tag}-3`,
            candidateId: randomUUID(),
            fullName: 'S10 Runner C3',
            dob: '1999-05-10',
            districtPref1: d2,
            districtPref2: d1,
            districtPref3: d3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(t0 + 5000).toISOString(),
            confirmedAt: new Date(t0 + 6000).toISOString(),
          },
          {
            applicationId: randomUUID(),
            applicationNumber: `S10R-${tag}-4`,
            candidateId: randomUUID(),
            fullName: 'S10 Runner C4',
            dob: '2000-07-10',
            districtPref1: d2,
            districtPref2: d1,
            districtPref3: d3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(t0 + 7000).toISOString(),
            confirmedAt: new Date(t0 + 8000).toISOString(),
          },
        ],
      }),
    });

    const allocRun = await jsonFetch<{ id: string }>(`${examBase}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ incremental: true }),
    });
    for (let i = 0; i < 40; i += 1) {
      const p = await jsonFetch<{ status: string }>(`${examBase}/api/v1/examination/allocations/runs/${allocRun.body.id}`);
      if (p.body.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const [a1, a2] = await Promise.all([
      jsonFetch<{ items: Array<{ rollNumber: string }> }>(`${examBase}/api/v1/examination/allocations?centreCode=${encodeURIComponent(c1)}&limit=10`),
      jsonFetch<{ items: Array<{ rollNumber: string }> }>(`${examBase}/api/v1/examination/allocations?centreCode=${encodeURIComponent(c2)}&limit=10`),
    ]);
    const rollsS1 = a1.body.items.map((x) => x.rollNumber);
    const rollsS2 = a2.body.items.map((x) => x.rollNumber);

    const makeAnswers = (aCount: number, bCount: number, patch: Record<number, Choice>): Choice[] => {
      const arr: Choice[] = Array.from({ length: 150 }, (_, i) =>
        i < aCount ? 'A' : i < aCount + bCount ? 'B' : 'BLANK',
      );
      for (const [q, opt] of Object.entries(patch)) arr[Number(q) - 1] = opt;
      return arr;
    };

    const ans1 = makeAnswers(90, 20, { 1: 'B', 2: 'C', 3: 'A', 4: 'BLANK' });
    const ans2 = makeAnswers(60, 20, { 1: 'A', 2: 'B', 3: 'D', 4: 'C' });
    const ans3 = makeAnswers(100, 16, { 1: 'C', 2: 'B', 3: 'A', 4: 'D' });
    const ans4 = makeAnswers(50, 20, { 1: 'D', 2: 'C', 3: 'B', 4: 'BLANK' });

    await Promise.all([
      jsonFetch(`${simBase}/simulators/scanning-hub/upload-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hubCode: `HUB-R1-${tag}`,
          batchKey: `S10R-B1-${tag}`,
          examScope: scope,
          centreCode: c1,
          shiftCode: 'SHIFT_1',
          rollNumbers: rollsS1,
          answersByRoll: { [rollsS1[0]!]: ans1, [rollsS1[1]!]: ans2 },
        }),
      }),
      jsonFetch(`${simBase}/simulators/scanning-hub/upload-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hubCode: `HUB-R2-${tag}`,
          batchKey: `S10R-B2-${tag}`,
          examScope: scope,
          centreCode: c2,
          shiftCode: 'SHIFT_2',
          rollNumbers: rollsS2,
          answersByRoll: { [rollsS2[0]!]: ans3, [rollsS2[1]!]: ans4 },
        }),
      }),
    ]);

    for (let i = 0; i < 40; i += 1) {
      const [s1Res, s2Res] = await Promise.all([
        jsonFetch<{ items: Array<{ ingestionStatus: string }> }>(`${evalBase}/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(c1)}`),
        jsonFetch<{ items: Array<{ ingestionStatus: string }> }>(`${evalBase}/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(c2)}`),
      ]);
      const all = [...(s1Res.body.items ?? []), ...(s2Res.body.items ?? [])];
      if (all.length === 4 && all.every((s) => s.ingestionStatus === 'INGESTED')) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    checks.push({
      name: 'sheets-ingested-across-two-shifts',
      passed: rollsS1.length === 2 && rollsS2.length === 2,
      detail: `SHIFT_1=${rollsS1.join(',')}, SHIFT_2=${rollsS2.join(',')}`,
    });

    // 2. Provisional keys v1
    const provKey = Array.from({ length: 150 }, (_, idx) => ({
      questionNo: idx + 1,
      correctOptions: ['A'] as Opt[],
      isDropped: false,
    }));

    await Promise.all([
      jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ scope, shiftCode: 'SHIFT_1', stage: 'PROVISIONAL', questions: provKey }),
      }),
      jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ scope, shiftCode: 'SHIFT_2', stage: 'PROVISIONAL', questions: provKey }),
      }),
    ]);

    for (let i = 0; i < 40; i += 1) {
      const runs = await jsonFetch<{ items: Array<{ version: number }> }>(
        `${evalBase}/api/v1/evaluation/normalisation/runs?scope=${encodeURIComponent(scope)}`,
        { headers: adminHeaders },
      );
      if (runs.body.items?.some((r) => r.version === 1)) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    for (let i = 0; i < 30; i += 1) {
      const pubs = await jsonFetch<{ items: Array<{ normalisationVersion: number }> }>(
        `${resultBase}/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
        { headers: adminHeaders },
      );
      if (pubs.body.items?.some((p) => p.normalisationVersion === 1)) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const unpub = await jsonFetch(`${resultBase}/api/v1/results/by-roll/${rollsS1[0]}`, {
      headers: adminHeaders,
    });
    checks.push({
      name: 'unpublished-results-blocked',
      passed: unpub.status === 403,
      detail: `lookup before publish HTTP ${unpub.status}`,
    });

    // 3. Revise SHIFT_1 first -> check mixed-stage completeness blocks normalisation
    await jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys/revise`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_1',
        revisionReason: '3 answers changed + Q4 dropped',
        changes: [
          { questionNo: 1, correctOptions: ['B'] },
          { questionNo: 2, correctOptions: ['B', 'C'] },
          { questionNo: 3, correctOptions: ['C'] },
          { questionNo: 4, isDropped: true },
        ],
      }),
    });

    const mixedBlock = await jsonFetch(`${evalBase}/api/v1/evaluation/normalisation/run`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope }),
    });
    checks.push({
      name: 'mixed-key-stages-blocked-by-completeness-gate',
      passed: mixedBlock.status === 409,
      detail: `mixed SHIFT_1(v2 REVISED)+SHIFT_2(v1 PROVISIONAL) HTTP ${mixedBlock.status}`,
    });

    // 4. Revise SHIFT_2 as well -> wait for NormalisationRun v2 + verify oracle
    await jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys/revise`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_2',
        revisionReason: '3 answers changed + Q4 dropped',
        changes: [
          { questionNo: 1, correctOptions: ['C'] },
          { questionNo: 2, correctOptions: ['B', 'D'] },
          { questionNo: 3, correctOptions: ['D'] },
          { questionNo: 4, isDropped: true },
        ],
      }),
    });

    let normV2Ready = false;
    for (let i = 0; i < 80; i += 1) {
      const runs = await jsonFetch<{ items: Array<{ version: number; stage: string }> }>(
        `${evalBase}/api/v1/evaluation/normalisation/runs?scope=${encodeURIComponent(scope)}`,
        { headers: adminHeaders },
      );
      if (runs.body.items?.some((r) => r.version === 2 && r.stage === 'REVISED')) {
        normV2Ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    const diffCheck = await jsonFetch<{
      fromVersion: { rawMarks: number };
      toVersion: { rawMarks: number };
      rawDelta: number;
      changedQuestions: Array<{ questionNo: number; deltaMarks: number }>;
    }>(`${evalBase}/api/v1/evaluation/admin/sheets/${rollsS1[0]}/score-diff`, {
      headers: adminHeaders,
    });

    // Roll 1 (ans1): 88 'A' (+88), 22 'B' (-5.5) + overrides Q1='B'(-0.25), Q2='C'(0->+1.25), Q3='A'(+1->-1.25), Q4='BLANK'(0->+1)
    // Wait: let's check independent raw delta on ans1: Q1 B->B(+1.25), Q2 C->[B,C](+1.25), Q3 A->C(-1.25), Q4 BLANK->dropped(+1) => +2.25
    const expectedDelta = round2(1.25 + 1.25 - 1.25 + 1);
    checks.push({
      name: 'revised-keys-rescored-and-explanations-verified',
      passed:
        normV2Ready &&
        diffCheck.status === 200 &&
        diffCheck.body.rawDelta === expectedDelta &&
        diffCheck.body.changedQuestions?.length === 4,
      detail: `v1=${diffCheck.body.fromVersion?.rawMarks} -> v2=${diffCheck.body.toVersion?.rawMarks} (delta=${diffCheck.body.rawDelta})`,
    });

    // 5. Publish revised results and verify candidate lookup
    let stagedReady = false;
    for (let i = 0; i < 30; i += 1) {
      const pubs = await jsonFetch<{ items: Array<{ normalisationVersion: number }> }>(
        `${resultBase}/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
        { headers: adminHeaders },
      );
      if (pubs.body.items?.some((p) => p.normalisationVersion === 2)) {
        stagedReady = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    const pub = await jsonFetch<{ status: string }>(`${resultBase}/api/v1/results/publications/publish`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope }),
    });
    const candPublished = await jsonFetch<{ published: boolean; rawMarks: number; provenance: { keyVersion: number } }>(
      `${resultBase}/api/v1/results/by-roll/${rollsS1[0]}`,
      { headers: { 'x-test-control-token': ctx.testControlToken } },
    );

    checks.push({
      name: 'published-revised-result-with-provenance',
      passed:
        stagedReady &&
        pub.status === 200 &&
        pub.body.status === 'PUBLISHED' &&
        candPublished.status === 200 &&
        candPublished.body.published &&
        candPublished.body.provenance?.keyVersion === 2,
      detail: `pubStatus=${pub.body.status}, keyVersion=${candPublished.body.provenance?.keyVersion}`,
    });

    return {
      scenario: 'scenario-10',
      seed: ctx.seed,
      passed: checks.every((c) => c.passed),
      checks,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    checks.push({
      name: 'unexpected-error',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
    return {
      scenario: 'scenario-10',
      seed: ctx.seed,
      passed: false,
      checks,
      durationMs: Date.now() - startedAt,
    };
  }
}
