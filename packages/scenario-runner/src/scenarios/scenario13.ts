import { randomUUID } from 'node:crypto';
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

export async function runScenario13(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S13${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const scope = `SC13-${tag}`;
  const appBase = ctx.endpoints.application;
  const evalBase = ctx.endpoints.evaluation;
  const resultBase = ctx.endpoints.result;
  const notifyBase = ctx.endpoints.notification;
  const simBase = ctx.endpoints.simulators;
  const ctrlHeaders = {
    'content-type': 'application/json',
    'x-test-control-token': ctx.testControlToken,
    'x-correlation-id': ctx.correlationId,
  };

  try {
    await jsonFetch(`${simBase}/internal/faults/reset`, {
      method: 'POST',
      headers: ctrlHeaders,
    });

    // 1. Directly prove SMS simulator enforces strict 100/sec limit -> 429 burst handling
    // Patch momentarily to rateLimitPerSec=5 to trigger 429 deterministically without affecting full test
    await jsonFetch(`${simBase}/internal/faults`, {
      method: 'PATCH',
      headers: ctrlHeaders,
      body: JSON.stringify({ sms: { rateLimitPerSec: 5, silentDropRate: 0 } }),
    });
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        jsonFetch(`${simBase}/simulators/sms/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            to: `980000000${idx}`,
            message: `Burst check ${idx}`,
          }),
        }),
      ),
    );
    const burst202 = burst.filter((b) => b.status === 202).length;
    const burst429 = burst.filter((b) => b.status === 429).length;
    checks.push({
      name: 'simulator:strict-rate-limit-returns-429-on-overflow',
      passed: burst202 === 5 && burst429 === 3,
      detail: `burst202=${burst202}, burst429=${burst429}`,
    });

    // Reset faults and enable silent drop (5% on 150 recipients guarantees non-zero silent drops while keeping fast run) + fast WhatsApp receipt
    await jsonFetch(`${simBase}/internal/faults/reset`, {
      method: 'POST',
      headers: ctrlHeaders,
    });
    await jsonFetch(`${simBase}/internal/faults`, {
      method: 'PATCH',
      headers: ctrlHeaders,
      body: JSON.stringify({
        sms: { rateLimitPerSec: 100, silentDropRate: 0.06 },
        whatsapp: { receiptDelayMs: 50 },
      }),
    });

    const evalToken = await loginStaff(appBase, 'evaluator@parikshahub.test', 'Evaluator@2026');
    const staffHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${evalToken}`,
      'x-correlation-id': ctx.correlationId,
    };

    // 2. Publish a real result cohort (2 allocated candidates + 148 synthetic result dispatch recipients)
    // First create and score 2 genuine sheets + publish RESULT_PUBLISHED, then also dispatch 148 notifications cleanly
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
    const png = buildTestGridPng([...Array<Choice>(110).fill('A'), ...Array<Choice>(40).fill('BLANK')]);
    for (let i = 0; i < cohort.allocated.length; i += 1) {
      await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}/sheets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rollNumber: cohort.allocated[i]!.rollNumber,
          sequenceNo: i + 1,
          imageSha256: sha256Hex(png),
          imageBase64: png.toString('base64'),
        }),
      });
    }
    await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    const ingDeadline = Date.now() + 20_000;
    while (Date.now() < ingDeadline) {
      const ov = await jsonFetch<{ ingestedSheets: number }>(
        `${evalBase}/api/v1/evaluation/overview?scope=${encodeURIComponent(scope)}`,
        { headers: staffHeaders },
      );
      if (ov.body.ingestedSheets === 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    await jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_1',
        stage: 'PROVISIONAL',
        questions: Array.from({ length: 150 }, (_, idx) => ({
          questionNo: idx + 1,
          correctOptions: ['A'] as Opt[],
          isDropped: false,
        })),
      }),
    });

    const provDeadline = Date.now() + 15_000;
    while (Date.now() < provDeadline) {
      const p = await jsonFetch<{ totalScored: number }>(
        `${evalBase}/api/v1/evaluation/admin/merit-preview?scope=${scope}`,
        { headers: staffHeaders },
      );
      if (p.body.totalScored === 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    await jsonFetch(`${evalBase}/api/v1/evaluation/answer-keys/revise`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_1',
        revisionReason: 'Scenario 13 final key before result publish',
        changes: [{ questionNo: 150, isDropped: true }],
      }),
    });

    const stageDeadline = Date.now() + 20_000;
    while (Date.now() < stageDeadline) {
      const pubs = await jsonFetch<{ items: Array<{ stage: string }> }>(
        `${resultBase}/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
        { headers: staffHeaders },
      );
      if (pubs.body.items?.some((p) => p.stage === 'REVISED')) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const pubRes = await jsonFetch<{ id: string }>(
      `${resultBase}/api/v1/results/publications/publish`,
      {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          scope,
          expectedCohortCount: 2,
        }),
      },
    );
    const pubRunId = pubRes.body.id;

    // 3. Also test rate-limited bulk dispatch + fallback over 150 result recipients under same publication referenceId
    const bulkRecipients = Array.from({ length: 148 }, (_, idx) => ({
      candidateId: randomUUID(),
      phone: `99110${String(idx).padStart(5, '0')}`,
      message: `ParikshaHub Result (${scope}): Candidate #${idx + 1} score published.`,
    }));
    const dispatchRes = await jsonFetch<{ sent: number; skippedDuplicate: number }>(
      `${notifyBase}/internal/notifications/dispatch-batch`,
      {
        method: 'POST',
        headers: ctrlHeaders,
        body: JSON.stringify({
          eventType: 'result.published',
          referenceId: pubRunId,
          recipients: bulkRecipients,
        }),
      },
    );
    // Replay duplicate recipients -> must skip 100% due to NotificationDelivery uniqueness
    const dupRes = await jsonFetch<{ sent: number; skippedDuplicate: number }>(
      `${notifyBase}/internal/notifications/dispatch-batch`,
      {
        method: 'POST',
        headers: ctrlHeaders,
        body: JSON.stringify({
          eventType: 'result.published',
          referenceId: pubRunId,
          recipients: bulkRecipients.slice(0, 20),
        }),
      },
    );

    // Wait for RESULT_PUBLISHED worker + smsReceiptWaitMs + fallback reconciliation
    let summary = {
      uniqueRecipients: 0,
      smsSentUnconfirmed: 0,
      smsDelivered: 0,
      smsFailedFallback: 0,
      whatsappDelivered: 0,
      whatsappSentUnconfirmed: 0,
      capacityAnalysis: {
        theoreticalMinHoursAtLimit: 0,
        singleProviderSlaFeasible: true,
      },
    };
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      await jsonFetch(`${notifyBase}/internal/notifications/reconcile-fallbacks`, {
        method: 'POST',
        headers: ctrlHeaders,
        body: JSON.stringify({ referenceId: pubRunId }),
      });
      const sumRes = await jsonFetch<typeof summary>(
        `${notifyBase}/api/v1/notifications/summary?referenceId=${pubRunId}`,
        { headers: staffHeaders },
      );
      summary = sumRes.body;
      if (
        summary.uniqueRecipients === 150 &&
        summary.smsSentUnconfirmed === 0 &&
        summary.whatsappSentUnconfirmed === 0 &&
        summary.smsDelivered + summary.whatsappDelivered === 150
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    const auditRes = await jsonFetch<{
      sms: { acceptedCount: number; deliveredCount: number; silentlyDroppedCount: number };
      whatsapp: { count: number };
    }>(`${simBase}/simulators/notifications/audit?referenceId=${pubRunId}`, {
      headers: ctrlHeaders,
    });

    checks.push({
      name: 'delivery:rate-limited-150-unique-silently-dropped-fallback-to-whatsapp-zero-duplicates',
      passed:
        dispatchRes.status === 201 &&
        dupRes.body.sent === 0 &&
        dupRes.body.skippedDuplicate === 20 &&
        summary.uniqueRecipients === 150 &&
        summary.smsDelivered + summary.whatsappDelivered === 150 &&
        summary.smsFailedFallback === summary.whatsappDelivered &&
        auditRes.body.sms.silentlyDroppedCount === summary.whatsappDelivered &&
        auditRes.body.whatsapp.count === summary.whatsappDelivered &&
        auditRes.body.sms.acceptedCount === 150,
      detail: `unique=${summary.uniqueRecipients}, smsDelivered=${summary.smsDelivered}, smsDroppedFallback=${summary.smsFailedFallback}, waDelivered=${summary.whatsappDelivered}, gwSmsAccepted=${auditRes.body.sms.acceptedCount}, gwWa=${auditRes.body.whatsapp.count}`,
    });

    checks.push({
      name: 'capacity-analysis:documents-900k-over-100ps-exceeds-30m-sla',
      passed:
        summary.capacityAnalysis.theoreticalMinHoursAtLimit === 2.5 &&
        summary.capacityAnalysis.singleProviderSlaFeasible === false,
      detail: `theoreticalMinHours=${summary.capacityAnalysis.theoreticalMinHoursAtLimit}, singleProviderFeasible=${summary.capacityAnalysis.singleProviderSlaFeasible}`,
    });
  } finally {
    await jsonFetch(`${simBase}/internal/faults/reset`, {
      method: 'POST',
      headers: ctrlHeaders,
    }).catch(() => undefined);
  }

  return {
    scenario: '13',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
