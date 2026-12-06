import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const APP_URL = process.env.APPLICATION_URL ?? 'http://localhost:4001';
const EXAM_URL = process.env.EXAMINATION_URL ?? 'http://localhost:4002';
const EVAL_URL = process.env.EVALUATION_URL ?? 'http://localhost:4003';
const RESULT_URL = process.env.RESULT_URL ?? 'http://localhost:4004';
const SIM_URL = process.env.SIMULATORS_URL ?? 'http://localhost:4010';
const TOKEN = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';

type Opt = 'A' | 'B' | 'C' | 'D';
type Choice = Opt | 'BLANK';

function round2(v: number): number {
  const s = v < 0 ? -1 : 1;
  return (s * Math.round((Math.abs(v) + Number.EPSILON) * 100)) / 100;
}

function oracleScore(
  responses: Choice[],
  key: Array<{ questionNo: number; correctOptions: Opt[]; isDropped: boolean }>,
): { raw: number; wrong: number } {
  let qMarks = 0;
  let wrong = 0;
  for (let i = 0; i < 150; i += 1) {
    const k = key[i]!;
    const r = responses[i]!;
    if (k.isDropped) {
      qMarks += 4;
    } else if (r === 'BLANK') {
      // 0
    } else if (k.correctOptions.includes(r)) {
      qMarks += 4;
    } else {
      wrong += 1;
      qMarks -= 1;
    }
  }
  return { raw: round2(qMarks / 4), wrong };
}

function oracleNorm(
  items: Array<{ rollNumber: string; shiftCode: string; raw: number; wrong: number; dob: string }>,
) {
  const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const sd = (arr: number[], m: number) =>
    Math.sqrt(arr.reduce((a, x) => a + (x - m) ** 2, 0) / arr.length);

  const allRaw = items.map((x) => x.raw);
  const overallMean = mean(allRaw);
  const overallSd = sd(allRaw, overallMean);

  const shiftStats = new Map<string, { mean: number; sd: number }>();
  for (const sc of ['SHIFT_1', 'SHIFT_2']) {
    const vals = items.filter((x) => x.shiftCode === sc).map((x) => x.raw);
    const m = mean(vals);
    shiftStats.set(sc, { mean: m, sd: sd(vals, m) });
  }

  return items
    .map((it) => {
      const st = shiftStats.get(it.shiftCode)!;
      const n = st.sd === 0 ? overallMean : ((it.raw - st.mean) / st.sd) * overallSd + overallMean;
      return { ...it, normalised: round2(n) };
    })
    .sort((a, b) => {
      if (b.normalised !== a.normalised) return b.normalised - a.normalised;
      if (a.wrong !== b.wrong) return a.wrong - b.wrong;
      if (a.dob !== b.dob) return a.dob.localeCompare(b.dob);
      return a.rollNumber.localeCompare(b.rollNumber);
    });
}

async function waitForEligible(appId: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/by-application/${appId}`);
    if (res.status === 200) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for eligible applicant ${appId}`);
}

async function waitForAllocationRun(runId: string) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/runs/${runId}`);
    if (res.status === 200) {
      const body = (await res.json()) as { status: string };
      if (body.status === 'COMPLETED' || body.status === 'FAILED') return body;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for allocation run ${runId}`);
}

async function waitForAllIngested(centreCode: string, expected: number) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${EVAL_URL}/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(centreCode)}&limit=50`,
    );
    if (res.status === 200) {
      const body = (await res.json()) as { items: Array<{ ingestionStatus: string }> };
      if (
        body.items.length === expected &&
        body.items.every((s) => s.ingestionStatus === 'INGESTED')
      ) {
        return body.items;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for sheets ingested at ${centreCode}`);
}

async function waitForNormStage(
  scope: string,
  stage: 'PROVISIONAL' | 'REVISED',
  authToken: string,
) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${EVAL_URL}/api/v1/evaluation/normalisation/runs?scope=${encodeURIComponent(scope)}`,
      { headers: { authorization: `Bearer ${authToken}` } },
    );
    if (res.status === 200) {
      const body = (await res.json()) as { items: Array<{ version: number; stage: string }> };
      const match = body.items.find((r) => r.stage === stage);
      if (match) return match;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for NormalisationRun stage=${stage} in ${scope}`);
}

async function waitForResultStaged(scope: string, normVersion: number, authToken: string) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${RESULT_URL}/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
      { headers: { authorization: `Bearer ${authToken}` } },
    );
    if (res.status === 200) {
      const body = (await res.json()) as {
        items: Array<{ normalisationVersion: number; status: string; stage: string }>;
      };
      const match = body.items.find((r) => r.normalisationVersion === normVersion);
      if (match) return match;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for staged ResultPublicationRun v${normVersion}`);
}

describe('Scenario 10: Revised answer key, re-scoring, normalisation & publication gate', () => {
  it('revises 3 answers + drops 1 question, prevents mixed-key finalisation and unpublished leaks, preserves v1 scores, and verifies against an independent oracle', { timeout: 120_000 }, async () => {
    const tag = randomUUID().slice(0, 6).toUpperCase();
    const scope = `S10-${tag}`;
    const dist1 = `X7-${tag}`;
    const dist2 = `Y7-${tag}`;
    const dist3 = `Z7-${tag}`;
    const c1Code = `C10A-${tag}`;
    const c2Code = `C10B-${tag}`;

    // 0. Authenticate Controller via /api/v1/auth/login to get genuine JWT
    const loginRes = await fetch(`${APP_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'controller@parikshahub.test',
        password: 'Controller@2026',
      }),
    });
    expect(loginRes.status).toBe(200);
    const ctrlAuth = (await loginRes.json()) as { token: string };
    const ctrlHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${ctrlAuth.token}`,
    };

    // 1. Provision two isolated centres in distinct shifts (SHIFT_1 in dist1, SHIFT_2 in dist2)
    const [c1Res, c2Res] = await Promise.all([
      fetch(`${EXAM_URL}/api/v1/examination/centres`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: c1Code,
          name: `S10 Shift1 Centre ${tag}`,
          districtCode: dist1,
          shifts: [{ shiftCode: 'SHIFT_1', startsAt: '2026-12-22T09:00:00.000Z', totalSeats: 10, groundFloorSeats: 5, scribeSeats: 2 }],
        }),
      }),
      fetch(`${EXAM_URL}/api/v1/examination/centres`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: c2Code,
          name: `S10 Shift2 Centre ${tag}`,
          districtCode: dist2,
          shifts: [{ shiftCode: 'SHIFT_2', startsAt: '2026-12-22T14:00:00.000Z', totalSeats: 10, groundFloorSeats: 5, scribeSeats: 2 }],
        }),
      }),
    ]);
    expect(c1Res.status).toBe(201);
    expect(c2Res.status).toBe(201);

    // 2. Register 1 real integrated candidate via /auth/register + another peer for auth isolation
    const dobReal = '1997-04-12';
    const candRes = await fetch(`${APP_URL}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `s10-real-${tag.toLowerCase()}@example.test`,
        phone: '9800010101',
        fullName: 'Aarav Scenario Ten',
        dob: dobReal,
        category: 'SC',
        password: 'S10Password@2026',
      }),
    });
    expect(candRes.status).toBe(201);
    const realCandAuth = (await candRes.json()) as { token: string; candidate: { id: string } };
    const realCand = realCandAuth.candidate;

    const otherCandRes = await fetch(`${APP_URL}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `s10-other-${tag.toLowerCase()}@example.test`,
        phone: '9800010109',
        fullName: 'Other S10 Candidate',
        dob: '1997-09-09',
        category: 'GENERAL',
        password: 'S10OtherPassword@2026',
      }),
    });
    expect(otherCandRes.status).toBe(201);
    const otherCandAuth = (await otherCandRes.json()) as { token: string };

    const appRes = await fetch(`${APP_URL}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        candidateId: realCand.id,
        districtPref1: dist1,
        districtPref2: dist2,
        districtPref3: dist3,
      }),
    });
    expect(appRes.status).toBe(201);
    const realApp = (await appRes.json()) as { id: string };
    await waitForEligible(realApp.id);

    const baseTime = new Date('2026-12-01T10:00:00.000Z').getTime();
    const s1PeerId = randomUUID();
    const s2AId = randomUUID();
    const s2BId = randomUUID();

    const seedRes = await fetch(`${EXAM_URL}/internal/examination/applicants/bulk`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-control-token': TOKEN },
      body: JSON.stringify({
        applicants: [
          {
            applicationId: s1PeerId,
            applicationNumber: `S10-${tag}-S1P`,
            candidateId: randomUUID(),
            fullName: 'Shift1 Peer',
            dob: '1999-08-20',
            districtPref1: dist1,
            districtPref2: dist2,
            districtPref3: dist3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(baseTime + 1000).toISOString(),
            confirmedAt: new Date(baseTime + 2000).toISOString(),
          },
          {
            applicationId: s2AId,
            applicationNumber: `S10-${tag}-S2A`,
            candidateId: randomUUID(),
            fullName: 'Shift2 Alpha',
            dob: '1998-01-15',
            districtPref1: dist2,
            districtPref2: dist1,
            districtPref3: dist3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(baseTime + 3000).toISOString(),
            confirmedAt: new Date(baseTime + 4000).toISOString(),
          },
          {
            applicationId: s2BId,
            applicationNumber: `S10-${tag}-S2B`,
            candidateId: randomUUID(),
            fullName: 'Shift2 Beta',
            dob: '1996-02-01',
            districtPref1: dist2,
            districtPref2: dist1,
            districtPref3: dist3,
            requiresGroundFloor: false,
            requiresScribe: false,
            submittedAt: new Date(baseTime + 5000).toISOString(),
            confirmedAt: new Date(baseTime + 6000).toISOString(),
          },
        ],
      }),
    });
    expect(seedRes.status).toBe(201);

    const allocRunRes = await fetch(`${EXAM_URL}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ incremental: true }),
    });
    const allocRun = (await allocRunRes.json()) as { id: string };
    await waitForAllocationRun(allocRun.id);

    const [a1Json, a2Json] = await Promise.all([
      fetch(`${EXAM_URL}/api/v1/examination/allocations?centreCode=${encodeURIComponent(c1Code)}&limit=10`).then((r) => r.json()),
      fetch(`${EXAM_URL}/api/v1/examination/allocations?centreCode=${encodeURIComponent(c2Code)}&limit=10`).then((r) => r.json()),
    ]) as [
      { items: Array<{ rollNumber: string; applicationId: string }> },
      { items: Array<{ rollNumber: string; applicationId: string }> },
    ];
    expect(a1Json.items).toHaveLength(2);
    expect(a2Json.items).toHaveLength(2);

    const realRoll = a1Json.items.find((x) => x.applicationId === realApp.id)!.rollNumber;
    const s1PeerRoll = a1Json.items.find((x) => x.applicationId === s1PeerId)!.rollNumber;
    const s2ARoll = a2Json.items.find((x) => x.applicationId === s2AId)!.rollNumber;
    const s2BRoll = a2Json.items.find((x) => x.applicationId === s2BId)!.rollNumber;

    // 3. Construct known 150-question OMR answers encoded directly onto PNG sheets
    const makeResp = (aCount: number, bCount: number, qOverride: Record<number, Choice> = {}): Choice[] => {
      const arr = Array.from({ length: 150 }, (_, idx): Choice => {
        if (idx < aCount) return 'A';
        if (idx < aCount + bCount) return 'B';
        return 'BLANK';
      });
      for (const [qStr, val] of Object.entries(qOverride)) {
        arr[Number(qStr) - 1] = val;
      }
      return arr;
    };

    const rReal = makeResp(100, 20, { 1: 'A', 2: 'B', 3: 'C', 4: 'BLANK' });
    const rS1Peer = makeResp(80, 12, { 1: 'B', 2: 'B', 3: 'D', 4: 'C' });
    const rS2A = makeResp(110, 16, { 1: 'A', 2: 'C', 3: 'BLANK', 4: 'D' });
    const rS2B = makeResp(70, 20, { 1: 'B', 2: 'D', 3: 'A', 4: 'BLANK' });

    const up1 = await fetch(`${SIM_URL}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: `HUB-S1-${tag}`,
        batchKey: `B10-S1-${tag}`,
        examScope: scope,
        centreCode: c1Code,
        shiftCode: 'SHIFT_1',
        rollNumbers: [realRoll, s1PeerRoll],
        answersByRoll: { [realRoll]: rReal, [s1PeerRoll]: rS1Peer },
      }),
    });
    expect(up1.status).toBe(200);

    const up2 = await fetch(`${SIM_URL}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: `HUB-S2-${tag}`,
        batchKey: `B10-S2-${tag}`,
        examScope: scope,
        centreCode: c2Code,
        shiftCode: 'SHIFT_2',
        rollNumbers: [s2ARoll, s2BRoll],
        answersByRoll: { [s2ARoll]: rS2A, [s2BRoll]: rS2B },
      }),
    });
    expect(up2.status).toBe(200);

    await Promise.all([waitForAllIngested(c1Code, 2), waitForAllIngested(c2Code, 2)]);

    // 4. Publish PROVISIONAL keys v1 for both shifts (default Q1..150 = ['A'])
    const provKeyQuestions = Array.from({ length: 150 }, (_, idx) => ({
      questionNo: idx + 1,
      correctOptions: ['A'] as Opt[],
      isDropped: false,
    }));

    const [pk1, pk2] = await Promise.all([
      fetch(`${EVAL_URL}/api/v1/evaluation/answer-keys`, {
        method: 'POST',
        headers: ctrlHeaders,
        body: JSON.stringify({ scope, shiftCode: 'SHIFT_1', stage: 'PROVISIONAL', questions: provKeyQuestions }),
      }),
      fetch(`${EVAL_URL}/api/v1/evaluation/answer-keys`, {
        method: 'POST',
        headers: ctrlHeaders,
        body: JSON.stringify({ scope, shiftCode: 'SHIFT_2', stage: 'PROVISIONAL', questions: provKeyQuestions }),
      }),
    ]);
    expect(pk1.status).toBe(201);
    expect(pk2.status).toBe(201);

    const normV1 = await waitForNormStage(scope, 'PROVISIONAL', ctrlAuth.token);
    expect(normV1.stage).toBe('PROVISIONAL');
    await waitForResultStaged(scope, normV1.version, ctrlAuth.token);

    // 5. Unpublished isolation checks:
    const forgedRolePreview = await fetch(
      `${EVAL_URL}/api/v1/evaluation/admin/merit-preview?scope=${encodeURIComponent(scope)}`,
      { headers: { 'x-admin-role': 'CONTROLLER' } },
    );
    expect(forgedRolePreview.status).toBe(401);

    const candRolePreview = await fetch(
      `${EVAL_URL}/api/v1/evaluation/admin/merit-preview?scope=${encodeURIComponent(scope)}`,
      { headers: { authorization: `Bearer ${realCandAuth.token}` } },
    );
    expect(candRolePreview.status).toBe(403);

    const unpubCand = await fetch(`${RESULT_URL}/api/v1/results/by-roll/${realRoll}`, {
      headers: { authorization: `Bearer ${realCandAuth.token}` },
    });
    expect(unpubCand.status).toBe(403);

    const pubProv = await fetch(`${RESULT_URL}/api/v1/results/publications/publish`, {
      method: 'POST',
      headers: ctrlHeaders,
      body: JSON.stringify({ scope }),
    });
    expect(pubProv.status).toBe(409);

    // 6. Revise ONLY SHIFT_1 first -> verify mixed-stage completeness check blocks (409)
    const changesS1 = [
      { questionNo: 1, correctOptions: ['C'] as Opt[] },
      { questionNo: 2, correctOptions: ['B', 'D'] as Opt[] }, // multi-correct
      { questionNo: 3, correctOptions: ['C'] as Opt[] },
      { questionNo: 4, isDropped: true },
    ];
    const rk1 = await fetch(`${EVAL_URL}/api/v1/evaluation/answer-keys/revise`, {
      method: 'POST',
      headers: ctrlHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_1',
        revisionReason: 'Changed Q1, Q2 (multi-correct), Q3 and dropped Q4',
        changes: changesS1,
      }),
    });
    expect(rk1.status).toBe(201);

    // Explicitly try normalisation while SHIFT_2 is still PROVISIONAL -> 409 conflict!
    const mixedNormAttempt = await fetch(`${EVAL_URL}/api/v1/evaluation/normalisation/run`, {
      method: 'POST',
      headers: ctrlHeaders,
      body: JSON.stringify({ scope }),
    });
    expect(mixedNormAttempt.status).toBe(409);

    // 7. Revise SHIFT_2 as well (3 changed answers + 1 dropped) -> worker scores & produces Normalisation v2
    const changesS2 = [
      { questionNo: 1, correctOptions: ['B'] as Opt[] },
      { questionNo: 2, correctOptions: ['B', 'C'] as Opt[] },
      { questionNo: 3, correctOptions: ['D'] as Opt[] },
      { questionNo: 4, isDropped: true },
    ];
    const rk2 = await fetch(`${EVAL_URL}/api/v1/evaluation/answer-keys/revise`, {
      method: 'POST',
      headers: ctrlHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_2',
        revisionReason: 'Changed Q1, Q2 (multi-correct), Q3 and dropped Q4',
        changes: changesS2,
      }),
    });
    expect(rk2.status).toBe(201);

    const normV2 = await waitForNormStage(scope, 'REVISED', ctrlAuth.token);
    expect(normV2.stage).toBe('REVISED');
    await waitForResultStaged(scope, normV2.version, ctrlAuth.token);

    // 8. Independent oracle comparison against admin merit preview v1 & v2
    const applyChanges = (
      changes: Array<{ questionNo: number; correctOptions?: Opt[]; isDropped?: boolean }>,
    ) => {
      const m = new Map(changes.map((c) => [c.questionNo, c]));
      return provKeyQuestions.map((q) => {
        const ch = m.get(q.questionNo);
        return {
          questionNo: q.questionNo,
          correctOptions: ch?.correctOptions ?? q.correctOptions,
          isDropped: ch?.isDropped ?? q.isDropped,
        };
      });
    };
    const revKeyS1 = applyChanges(changesS1);
    const revKeyS2 = applyChanges(changesS2);

    const expectedProvOracle = oracleNorm([
      { rollNumber: realRoll, shiftCode: 'SHIFT_1', ...oracleScore(rReal, provKeyQuestions), dob: dobReal },
      { rollNumber: s1PeerRoll, shiftCode: 'SHIFT_1', ...oracleScore(rS1Peer, provKeyQuestions), dob: '1999-08-20' },
      { rollNumber: s2ARoll, shiftCode: 'SHIFT_2', ...oracleScore(rS2A, provKeyQuestions), dob: '1998-01-15' },
      { rollNumber: s2BRoll, shiftCode: 'SHIFT_2', ...oracleScore(rS2B, provKeyQuestions), dob: '1996-02-01' },
    ]);

    const expectedRevOracle = oracleNorm([
      { rollNumber: realRoll, shiftCode: 'SHIFT_1', ...oracleScore(rReal, revKeyS1), dob: dobReal },
      { rollNumber: s1PeerRoll, shiftCode: 'SHIFT_1', ...oracleScore(rS1Peer, revKeyS1), dob: '1999-08-20' },
      { rollNumber: s2ARoll, shiftCode: 'SHIFT_2', ...oracleScore(rS2A, revKeyS2), dob: '1998-01-15' },
      { rollNumber: s2BRoll, shiftCode: 'SHIFT_2', ...oracleScore(rS2B, revKeyS2), dob: '1996-02-01' },
    ]);

    // Check previous version v1 is preserved unchanged
    const previewV1Res = await fetch(
      `${EVAL_URL}/api/v1/evaluation/admin/merit-preview?scope=${encodeURIComponent(scope)}&version=${normV1.version}`,
      { headers: ctrlHeaders },
    );
    expect(previewV1Res.status).toBe(200);
    const previewV1 = (await previewV1Res.json()) as {
      items: Array<{ rollNumber: string; rawMarks: number; normalisedMarks: number; meritRank: number }>;
    };
    expect(
      previewV1.items.map((x) => ({ rollNumber: x.rollNumber, raw: x.rawMarks, norm: x.normalisedMarks })),
    ).toEqual(expectedProvOracle.map((x) => ({ rollNumber: x.rollNumber, raw: x.raw, norm: x.normalised })));

    // Check revised final version matches independent oracle
    const previewV2Res = await fetch(
      `${EVAL_URL}/api/v1/evaluation/admin/merit-preview?scope=${encodeURIComponent(scope)}&version=${normV2.version}`,
      { headers: ctrlHeaders },
    );
    expect(previewV2Res.status).toBe(200);
    const previewV2 = (await previewV2Res.json()) as {
      items: Array<{
        rollNumber: string;
        rawMarks: number;
        normalisedMarks: number;
        meritRank: number;
        provenance: { s3Key: string; imageSha256: string; keyVersion: number; normalisationVersion: number };
      }>;
    };
    expect(
      previewV2.items.map((x) => ({ rollNumber: x.rollNumber, raw: x.rawMarks, norm: x.normalisedMarks, rank: x.meritRank })),
    ).toEqual(
      expectedRevOracle.map((x, idx) => ({ rollNumber: x.rollNumber, raw: x.raw, norm: x.normalised, rank: idx + 1 })),
    );
    expect(previewV2.items.every((x) => x.provenance.keyVersion === 2 && x.provenance.normalisationVersion === normV2.version && x.provenance.s3Key.includes(x.rollNumber))).toBe(true);

    // Verify per-question explanations on realRoll
    const diffRes = await fetch(
      `${EVAL_URL}/api/v1/evaluation/admin/sheets/${realRoll}/score-diff`,
      { headers: ctrlHeaders },
    );
    expect(diffRes.status).toBe(200);
    const diff = (await diffRes.json()) as {
      fromVersion: { keyVersion: number; rawMarks: number };
      toVersion: { keyVersion: number; rawMarks: number };
      rawDelta: number;
      changedQuestions: Array<{ questionNo: number; deltaMarks: number; reason: string }>;
    };
    expect(diff.fromVersion.keyVersion).toBe(1);
    expect(diff.toVersion.keyVersion).toBe(2);
    expect(diff.changedQuestions.map((c) => c.questionNo)).toEqual([1, 2, 3, 4]);
    expect(diff.changedQuestions.map((c) => c.deltaMarks)).toEqual([-1.25, 1.25, 1.25, 1]);
    expect(diff.rawDelta).toBe(2.25);

    // 9. Publish final revised result -> candidate access allowed ONLY for owner JWT
    const pubRes = await fetch(`${RESULT_URL}/api/v1/results/publications/publish`, {
      method: 'POST',
      headers: ctrlHeaders,
      body: JSON.stringify({ scope }),
    });
    expect(pubRes.status).toBe(200);

    const forgedCandRes = await fetch(`${RESULT_URL}/api/v1/results/by-roll/${realRoll}`, {
      headers: { 'x-candidate-id': realCand.id },
    });
    expect(forgedCandRes.status).toBe(401);

    const wrongCandRes = await fetch(`${RESULT_URL}/api/v1/results/by-roll/${realRoll}`, {
      headers: { authorization: `Bearer ${otherCandAuth.token}` },
    });
    expect(wrongCandRes.status).toBe(403);

    const ownerCandRes = await fetch(`${RESULT_URL}/api/v1/results/by-roll/${realRoll}`, {
      headers: { authorization: `Bearer ${realCandAuth.token}` },
    });
    expect(ownerCandRes.status).toBe(200);
    const ownerBody = (await ownerCandRes.json()) as {
      published: boolean;
      rawMarks: number;
      normalisedMarks: number;
      provenance: { keyVersion: number; normalisationVersion: number };
      scoreDiff: { rawDelta: number; changedQuestions: Array<{ questionNo: number }> };
    };
    expect(ownerBody.published).toBe(true);
    expect(ownerBody.rawMarks).toBe(expectedRevOracle.find((x) => x.rollNumber === realRoll)!.raw);
    expect(ownerBody.normalisedMarks).toBe(expectedRevOracle.find((x) => x.rollNumber === realRoll)!.normalised);
    expect(ownerBody.provenance.keyVersion).toBe(2);
    expect(ownerBody.provenance.normalisationVersion).toBe(2);
    expect(ownerBody.scoreDiff.rawDelta).toBe(2.25);
    expect(ownerBody.scoreDiff.changedQuestions).toHaveLength(4);
  });
});
