import { execSync } from 'node:child_process';
import type { ScenarioContext, ScenarioResult } from '../runner';
import {
  buildTestGridPng,
  type Choice,
  jsonFetch,
  loginStaff,
  type Opt,
  seedIsolatedAllocatedCohort,
  sha256Hex,
} from './eval-helpers';

const EVAL_WORKER_CONTAINER =
  process.env.EVAL_WORKER_CONTAINER ?? 'pariskhahub-evaluation-worker-1';

export async function runScenario11(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S11${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const scope = `SC11-${tag}`;
  const evalBase = ctx.endpoints.evaluation;

  try {
    const evalToken = await loginStaff(
      ctx.endpoints.application,
      'evaluator@parikshahub.test',
      'Evaluator@2026',
    );
    const evalHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${evalToken}`,
      'x-correlation-id': ctx.correlationId,
    };

    const sheetCount = 30;
    const cohort = await seedIsolatedAllocatedCohort({
      appUrl: ctx.endpoints.application,
      examUrl: ctx.endpoints.examination,
      testControlToken: ctx.testControlToken,
      correlationId: ctx.correlationId,
      tag,
      countPerShift: sheetCount,
      shifts: ['SHIFT_1'],
    });

    const firstCentre = cohort.allocated[0]!.centreCode;
    const batchInit = await jsonFetch<{ session: { id: string } }>(
      `${evalBase}/api/v1/evaluation/batches/init`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
        body: JSON.stringify({
          hubCode: `HUB-${tag}`,
          batchKey: `BATCH-${tag}`,
          examScope: scope,
          centreCode: firstCentre,
          shiftCode: 'SHIFT_1',
          expectedCount: sheetCount,
        }),
      },
    );

    const choices: Choice[] = [
      ...Array<Choice>(100).fill('A'),
      ...Array<Choice>(20).fill('B'),
      ...Array<Choice>(30).fill('BLANK'),
    ];
    const pngBytes = buildTestGridPng(choices);
    const pngSha = sha256Hex(pngBytes);
    const pngB64 = pngBytes.toString('base64');

    for (let i = 0; i < cohort.allocated.length; i += 1) {
      const a = cohort.allocated[i]!;
      await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batchInit.body.session.id}/sheets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
        body: JSON.stringify({
          rollNumber: a.rollNumber,
          sequenceNo: i + 1,
          imageSha256: pngSha,
          imageBase64: pngB64,
        }),
      });
    }

    // Wait until all 30 sheets are INGESTED
    const ingDeadline = Date.now() + 25_000;
    while (Date.now() < ingDeadline) {
      const ov = await jsonFetch<{ ingestedSheets: number }>(
        `${evalBase}/api/v1/evaluation/overview?scope=${encodeURIComponent(scope)}`,
        { headers: evalHeaders },
      );
      if (ov.body.ingestedSheets === sheetCount) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const v1Questions = Array.from({ length: 150 }, (_, idx) => ({
      questionNo: idx + 1,
      correctOptions: ['A' as Opt],
      isDropped: false,
    }));
    const v1Res = await jsonFetch<{ scoringJob: { id: string } }>(
      `${evalBase}/api/v1/evaluation/answer-keys`,
      {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          scope,
          shiftCode: 'SHIFT_1',
          stage: 'PROVISIONAL',
          questions: v1Questions,
        }),
      },
    );
    const v1Deadline = Date.now() + 25_000;
    let v1Done = false;
    while (Date.now() < v1Deadline) {
      const jr = await jsonFetch<{ status: string; scoredSheets: number }>(
        `${evalBase}/api/v1/evaluation/scoring-jobs/${v1Res.body.scoringJob.id}`,
        { headers: evalHeaders },
      );
      if (jr.status === 200 && jr.body.status === 'COMPLETED' && jr.body.scoredSheets === sheetCount) {
        v1Done = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    checks.push({
      name: 'provisional:v1-scored-30-sheets',
      passed: v1Done,
      detail: `scored=${v1Done ? sheetCount : 'timeout'}`,
    });

    // Publish REVISED v2 with chunkSize=5 & chunkDelayMs=350 so we can kill worker deterministically halfway
    const v2Res = await jsonFetch<{ scoringJob: { id: string } }>(
      `${evalBase}/api/v1/evaluation/answer-keys/revise`,
      {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          scope,
          shiftCode: 'SHIFT_1',
          revisionReason: 'Scenario 11 worker crash test',
          changes: [
            { questionNo: 101, correctOptions: ['B', 'C'] },
            { questionNo: 102, correctOptions: ['B'] },
            { questionNo: 1, correctOptions: ['C'] },
            { questionNo: 125, isDropped: true },
          ],
          chunkSize: 5,
          chunkDelayMs: 350,
        }),
      },
    );

    const v2JobId = v2Res.body.scoringJob.id;
    let midScored = 0;
    const midDeadline = Date.now() + 20_000;
    while (Date.now() < midDeadline) {
      const jr = await jsonFetch<{ status: string; scoredSheets: number }>(
        `${evalBase}/api/v1/evaluation/scoring-jobs/${v2JobId}`,
        { headers: evalHeaders },
      );
      if (jr.body.scoredSheets >= 5 && jr.body.status === 'RUNNING') {
        midScored = jr.body.scoredSheets;
        execSync(`docker kill ${EVAL_WORKER_CONTAINER}`, { stdio: 'ignore' });
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }

    checks.push({
      name: 'fault-injection:killed-evaluation-worker-mid-rescore',
      passed: midScored >= 5 && midScored < sheetCount,
      detail: `killedAt=${midScored}/${sheetCount}`,
    });

    // Restart worker and verify resume completes 30/30 without duplicates and preserves v1
    execSync(`docker start ${EVAL_WORKER_CONTAINER}`, { stdio: 'ignore' });

    const recDeadline = Date.now() + 40_000;
    let finalJob: { status: string; scoredSheets: number; resumeCount: number } | null = null;
    while (Date.now() < recDeadline) {
      const jr = await jsonFetch<{ status: string; scoredSheets: number; resumeCount: number }>(
        `${evalBase}/api/v1/evaluation/scoring-jobs/${v2JobId}`,
        { headers: evalHeaders },
      );
      if (jr.status === 200 && jr.body.status === 'COMPLETED' && jr.body.scoredSheets === sheetCount) {
        finalJob = jr.body;
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    const diffCheck = await jsonFetch<{
      fromVersion: { keyVersion: number; rawMarks: number };
      toVersion: { keyVersion: number; rawMarks: number };
      rawDelta: number;
      provenance: { imageSha256: string };
    }>(
      `${evalBase}/api/v1/evaluation/admin/sheets/${cohort.allocated[0]!.rollNumber}/score-diff`,
      { headers: evalHeaders },
    );

    checks.push({
      name: 'recovery:resumed-to-100pct-preserved-v1-provenance',
      passed:
        finalJob !== null &&
        finalJob.scoredSheets === sheetCount &&
        finalJob.resumeCount >= 1 &&
        diffCheck.status === 200 &&
        diffCheck.body.fromVersion?.keyVersion === 1 &&
        diffCheck.body.fromVersion?.rawMarks === 95 &&
        diffCheck.body.toVersion?.keyVersion === 2 &&
        diffCheck.body.toVersion?.rawMarks === 97.25 &&
        diffCheck.body.rawDelta === 2.25 &&
        diffCheck.body.provenance?.imageSha256 === pngSha,
      detail: `scored=${finalJob?.scoredSheets}, resumeCount=${finalJob?.resumeCount}, v1=${diffCheck.body.fromVersion?.rawMarks}->v2=${diffCheck.body.toVersion?.rawMarks}`,
    });
  } finally {
    try {
      execSync(`docker start ${EVAL_WORKER_CONTAINER}`, { stdio: 'ignore' });
    } catch {
      // ignore if already running
    }
  }

  return {
    scenario: '11',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
