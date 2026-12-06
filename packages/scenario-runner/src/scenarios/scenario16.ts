import type { ScenarioContext, ScenarioResult } from '../runner';
import {
  buildTestGridPng,
  type Choice,
  jsonFetch,
  loginStaff,
  seedIsolatedAllocatedCohort,
  sha256Hex,
} from './eval-helpers';

export async function runScenario16(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S16${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const scope = `SC16-${tag}`;
  const evalBase = ctx.endpoints.evaluation;

  const evalToken = await loginStaff(
    ctx.endpoints.application,
    'evaluator@parikshahub.test',
    'Evaluator@2026',
  );
  const staffHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${evalToken}`,
    'x-correlation-id': ctx.correlationId,
  };

  const cohort = await seedIsolatedAllocatedCohort({
    appUrl: ctx.endpoints.application,
    examUrl: ctx.endpoints.examination,
    testControlToken: ctx.testControlToken,
    correlationId: ctx.correlationId,
    tag,
    countPerShift: 3,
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
        expectedCount: 3,
      }),
    },
  );
  const batchId = batch.body.session.id;

  // Inject corrupt bytes first into RabbitMQ ingestion queue
  const corruptBytes = Buffer.from('CORRUPT-IMAGE-BYTES-NOT-PNG');
  const injectRes = await jsonFetch(`${evalBase}/internal/evaluation/batches/${batchId}/corrupt-queue-inject`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-test-control-token': ctx.testControlToken,
      'x-correlation-id': ctx.correlationId,
    },
    body: JSON.stringify({
      rollNumber: cohort.allocated[0]!.rollNumber,
      sequenceNo: 1,
      imageSha256: sha256Hex(corruptBytes),
      imageBase64: corruptBytes.toString('base64'),
    }),
  });
  checks.push({
    name: 'corrupt-injection:enqueued-corrupt-bytes',
    passed: injectRes.status === 201,
    detail: `HTTP ${injectRes.status}`,
  });

  // Upload 2 healthy OMR sheets right behind the corrupt sheet
  const validPng = buildTestGridPng(Array<Choice>(150).fill('A'));
  const validSha = sha256Hex(validPng);
  const validB64 = validPng.toString('base64');
  for (let i = 1; i <= 2; i += 1) {
    await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batchId}/sheets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rollNumber: cohort.allocated[i]!.rollNumber,
        sequenceNo: i + 1,
        imageSha256: validSha,
        imageBase64: validB64,
      }),
    });
  }

  // Wait for healthy sheets to finish INGESTED while corrupt sheet marks CORRUPT + dlqRouted
  const deadline = Date.now() + 25_000;
  let healthyDone = false;
  let corruptDone = false;
  while (Date.now() < deadline) {
    const [s0, s1, s2] = await Promise.all([
      jsonFetch<{ ingestionStatus: string; dlqRouted: boolean }>(
        `${evalBase}/api/v1/evaluation/sheets/by-roll/${cohort.allocated[0]!.rollNumber}`,
      ),
      jsonFetch<{ ingestionStatus: string }>(
        `${evalBase}/api/v1/evaluation/sheets/by-roll/${cohort.allocated[1]!.rollNumber}`,
      ),
      jsonFetch<{ ingestionStatus: string }>(
        `${evalBase}/api/v1/evaluation/sheets/by-roll/${cohort.allocated[2]!.rollNumber}`,
      ),
    ]);
    corruptDone = s0.body.ingestionStatus === 'CORRUPT' && s0.body.dlqRouted === true;
    healthyDone = s1.body.ingestionStatus === 'INGESTED' && s2.body.ingestionStatus === 'INGESTED';
    if (corruptDone && healthyDone) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  checks.push({
    name: 'isolation:corrupt-dlq-without-blocking-healthy-sheets',
    passed: corruptDone && healthyDone,
    detail: `corruptIsolated=${corruptDone}, healthyIngested=${healthyDone}`,
  });

  // Verify operator alert & completeness block
  const alertsRes = await jsonFetch<{
    items: Array<{ id: string; rollNumber: string; alertType: string; acknowledged: boolean }>;
  }>(`${evalBase}/api/v1/evaluation/alerts?scope=${encodeURIComponent(scope)}`, {
    headers: staffHeaders,
  });
  const matchingAlert = alertsRes.body.items?.find(
    (a) => a.rollNumber === cohort.allocated[0]!.rollNumber && a.alertType === 'CORRUPT_SHEET_ISOLATED',
  );

  const normBlocked = await jsonFetch(`${evalBase}/api/v1/evaluation/normalisation/run`, {
    method: 'POST',
    headers: staffHeaders,
    body: JSON.stringify({ scope }),
  });

  checks.push({
    name: 'alerting-and-gate:operator-notified-and-normalisation-blocked',
    passed: Boolean(matchingAlert) && normBlocked.status === 409,
    detail: `alertFound=${Boolean(matchingAlert)}, normStatus=${normBlocked.status}`,
  });

  return {
    scenario: '16',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
