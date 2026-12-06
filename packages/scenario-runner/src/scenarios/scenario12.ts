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

const EVAL_SVC_CONTAINER =
  process.env.EVAL_SERVICE_CONTAINER ?? 'pariskhahub-evaluation-service-1';

export async function runScenario12(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S12${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const scope = `SC12-${tag}`;
  const evalBase = ctx.endpoints.evaluation;
  const resultBase = ctx.endpoints.result;
  const appBase = ctx.endpoints.application;
  const ctrlAuthHeaders = {
    'content-type': 'application/json',
    'x-test-control-token': ctx.testControlToken,
    'x-correlation-id': ctx.correlationId,
  };

  try {
    const evalToken = await loginStaff(appBase, 'evaluator@parikshahub.test', 'Evaluator@2026');
    const staffHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${evalToken}`,
      'x-correlation-id': ctx.correlationId,
    };

    const cohort = await seedIsolatedAllocatedCohort({
      appUrl: appBase,
      examUrl: ctx.endpoints.examination,
      testControlToken: ctx.testControlToken,
      correlationId: ctx.correlationId,
      tag,
      countPerShift: 2,
      shifts: ['SHIFT_1'],
    });

    const batch = await jsonFetch<{ session: { id: string } }>(
      `${evalBase}/api/v1/evaluation/batches/init`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hubCode: `HUB-${tag}`,
          batchKey: `BATCH-${tag}`,
          examScope: scope,
          centreCode: cohort.allocated[0]!.centreCode,
          shiftCode: 'SHIFT_1',
          expectedCount: 2,
        }),
      },
    );

    const choices: Choice[] = [...Array<Choice>(120).fill('A'), ...Array<Choice>(30).fill('BLANK')];
    const png = buildTestGridPng(choices);
    const sha = sha256Hex(png);
    const b64 = png.toString('base64');

    for (let i = 0; i < 2; i += 1) {
      await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}/sheets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rollNumber: cohort.allocated[i]!.rollNumber,
          sequenceNo: i + 1,
          imageSha256: sha,
          imageBase64: b64,
        }),
      });
    }

    const ingDeadline = Date.now() + 20_000;
    while (Date.now() < ingDeadline) {
      const ov = await jsonFetch<{ ingestedSheets: number }>(
        `${evalBase}/api/v1/evaluation/overview?scope=${encodeURIComponent(scope)}`,
        { headers: staffHeaders },
      );
      if (ov.body.ingestedSheets === 2) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const provQ = Array.from({ length: 150 }, (_, idx) => ({
      questionNo: idx + 1,
      correctOptions: ['A' as Opt],
      isDropped: false,
    }));
    await jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({ scope, shiftCode: 'SHIFT_1', stage: 'PROVISIONAL', questions: provQ }),
    });
    await new Promise((r) => setTimeout(r, 800));

    await jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys/revise`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_1',
        revisionReason: 'Scenario 12 scheduled release',
        changes: [{ questionNo: 150, isDropped: true }],
      }),
    });

    // Wait for REVISED result staging in result-service
    const stageDeadline = Date.now() + 25_000;
    let staged = false;
    while (Date.now() < stageDeadline) {
      const pubs = await jsonFetch<{ items: Array<{ stage: string }> }>(
        `${resultBase}/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
        { headers: staffHeaders },
      );
      if (pubs.body.items?.some((p) => p.stage === 'REVISED')) {
        staged = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    // Wrong cohort count must be rejected 409
    const badCohort = await jsonFetch(`${resultBase}/api/v1/results/publications/publish`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({ scope, expectedCohortCount: 999 }),
    });
    checks.push({
      name: 'completeness:rejects-mismatched-cohort-409',
      passed: staged && badCohort.status === 409,
      detail: `staged=${staged}, badCohortStatus=${badCohort.status}`,
    });

    // Reset clock first so virtual time starts clean
    await jsonFetch(`${appBase}/internal/clock/reset`, {
      method: 'POST',
      headers: ctrlAuthHeaders,
    });

    // Schedule for T + 10m using injectable clock
    const nowRes = await jsonFetch<{ now: string }>(`${appBase}/internal/clock`, {
      headers: { 'x-test-control-token': ctx.testControlToken },
    });
    const baseMs = new Date(nowRes.body.now).getTime();
    const publishAt = new Date(baseMs + 10 * 60_000).toISOString();
    const sched = await jsonFetch<{ status: string }>(
      `${resultBase}/api/v1/results/publications/publish`,
      {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({ scope, publishAt, expectedCohortCount: 2 }),
      },
    );

    const earlyMerit = await jsonFetch(`${resultBase}/api/v1/results/merit?scope=${encodeURIComponent(scope)}`);
    checks.push({
      name: 'schedule:blocks-premature-access-before-minute',
      passed: sched.status === 200 && sched.body.status === 'SCHEDULED' && earlyMerit.status === 403,
      detail: `schedStatus=${sched.body.status}, prePublishMerit=${earlyMerit.status}`,
    });

    // Set virtual clock to T + 10m 2s -> simultaneous release -> stop evaluation-service -> read model continues serving
    await jsonFetch(`${appBase}/internal/clock/set`, {
      method: 'POST',
      headers: ctrlAuthHeaders,
      body: JSON.stringify({ now: new Date(baseMs + 602_000).toISOString() }),
    });

    await jsonFetch(`${resultBase}/internal/results/publish-due`, {
      method: 'POST',
      headers: ctrlAuthHeaders,
    });

    execSync(`docker stop ${EVAL_SVC_CONTAINER}`, { stdio: 'ignore' });
    const [meritLive, r0, r1] = await Promise.all([
      jsonFetch<{ published: boolean; items: unknown[] }>(
        `${resultBase}/api/v1/results/merit?scope=${encodeURIComponent(scope)}`,
      ),
      jsonFetch<{ published: boolean }>(
        `${resultBase}/api/v1/results/by-roll/${cohort.allocated[0]!.rollNumber}`,
        { headers: ctrlAuthHeaders },
      ),
      jsonFetch<{ published: boolean }>(
        `${resultBase}/api/v1/results/by-roll/${cohort.allocated[1]!.rollNumber}`,
        { headers: ctrlAuthHeaders },
      ),
    ]);

    checks.push({
      name: 'read-model:simultaneous-availability-during-scoring-outage',
      passed:
        meritLive.status === 200 &&
        meritLive.body.items.length === 2 &&
        r0.status === 200 &&
        r1.status === 200,
      detail: `merit=${meritLive.status}, r0=${r0.status}, r1=${r1.status} while evaluation-service stopped`,
    });
  } finally {
    try {
      execSync(`docker start ${EVAL_SVC_CONTAINER}`, { stdio: 'ignore' });
      const readyDeadline = Date.now() + 20_000;
      while (Date.now() < readyDeadline) {
        const ready = await jsonFetch(`${evalBase}/ready`).catch(() => ({ status: 0 }));
        if (ready.status === 200) break;
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch {
      // ignore
    }
    await jsonFetch(`${appBase}/internal/clock/reset`, {
      method: 'POST',
      headers: ctrlAuthHeaders,
    }).catch(() => undefined);
  }

  return {
    scenario: '12',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
