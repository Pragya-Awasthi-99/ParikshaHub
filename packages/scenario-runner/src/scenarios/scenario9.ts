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

export async function runScenario9(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const tag = `S9${Math.floor(ctx.rand() * 1_000_000).toString(36).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const scope = `SC9-${tag}`;
  const appBase = ctx.endpoints.application;
  const evalBase = ctx.endpoints.evaluation;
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
    // Simulate a transient 503 on first refund gateway attempt to prove retry + single-refund idempotency
    await jsonFetch(`${simBase}/internal/faults`, {
      method: 'PATCH',
      headers: ctrlHeaders,
      body: JSON.stringify({ payment: { failFirstRefundAttempt: true } }),
    });

    const evalToken = await loginStaff(appBase, 'evaluator@parikshahub.test', 'Evaluator@2026');
    const staffHeaders = {
      'content-type': 'application/json',
      authorization: `Bearer ${evalToken}`,
      'x-correlation-id': ctx.correlationId,
    };

    // Register genuine candidate accounts FIRST so their JWT candidateIds own the allocated roll numbers
    const [regA, regB] = await Promise.all([
      jsonFetch<{ candidate: { id: string }; token: string }>(`${appBase}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `s9a-${tag.toLowerCase()}@parikshahub.test`,
          phone: '9876511111',
          fullName: 'Scenario 9 Candidate A',
          dob: '1997-04-12',
          category: 'GENERAL',
          password: 'Password@123',
        }),
      }),
      jsonFetch<{ candidate: { id: string }; token: string }>(`${appBase}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `s9b-${tag.toLowerCase()}@parikshahub.test`,
          phone: '9876522222',
          fullName: 'Scenario 9 Candidate B',
          dob: '1997-08-20',
          category: 'OBC',
          password: 'Password@123',
        }),
      }),
    ]);
    if (regA.status !== 201 || regB.status !== 201) {
      throw new Error(`Candidate registration failed: A=${regA.status}, B=${regB.status}`);
    }
    const headersA = {
      'content-type': 'application/json',
      authorization: `Bearer ${regA.body.token}`,
      'x-correlation-id': ctx.correlationId,
    };
    const headersB = {
      'content-type': 'application/json',
      authorization: `Bearer ${regB.body.token}`,
      'x-correlation-id': ctx.correlationId,
    };
    const candAAppId = regA.body.candidate.id;
    const candBAppId = regB.body.candidate.id;

    const cohort = await seedIsolatedAllocatedCohort({
      appUrl: appBase,
      examUrl: ctx.endpoints.examination,
      testControlToken: ctx.testControlToken,
      correlationId: ctx.correlationId,
      tag,
      countPerShift: 2,
      shifts: ['SHIFT_1'],
      candidateIds: [candAAppId, candBAppId],
    });
    const candA = cohort.allocated[0]!;
    const candB = cohort.allocated[1]!;

    // Upload 2 OMR sheets so revising answer key from upheld objection genuinely re-scores them
    const batch = await jsonFetch<{ session: { id: string } }>(
      `${evalBase}/api/v1/evaluation/batches/init`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hubCode: `HUB-${tag}`,
          batchKey: `BATCH-${tag}`,
          examScope: scope,
          centreCode: candA.centreCode,
          shiftCode: 'SHIFT_1',
          expectedCount: 2,
        }),
      },
    );

    // Cand A marks B on Q3 (provisional key says A, Cand A objects proposing B!)
    const choicesA: Choice[] = Array<Choice>(150).fill('A');
    choicesA[2] = 'B';
    const pngA = buildTestGridPng(choicesA);
    const pngB = buildTestGridPng(Array<Choice>(150).fill('A'));

    await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}/sheets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rollNumber: candA.rollNumber,
        sequenceNo: 1,
        imageSha256: sha256Hex(pngA),
        imageBase64: pngA.toString('base64'),
      }),
    });
    await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}/sheets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rollNumber: candB.rollNumber,
        sequenceNo: 2,
        imageSha256: sha256Hex(pngB),
        imageBase64: pngB.toString('base64'),
      }),
    });
    await jsonFetch(`${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });

    const ingestDeadline = Date.now() + 15_000;
    while (Date.now() < ingestDeadline) {
      const b = await jsonFetch<{ status: string; ingestedCount: number }>(
        `${evalBase}/api/v1/evaluation/batches/${batch.body.session.id}`,
      );
      if (b.body.ingestedCount === 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const provisionalKey = await jsonFetch<{ answerKey: { id: string } }>(
      `${evalBase}/api/v1/evaluation/answer-keys`,
      {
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
      },
    );

    // Wait for baseline v1 scoring job
    const v1Deadline = Date.now() + 15_000;
    while (Date.now() < v1Deadline) {
      const p = await jsonFetch<{ totalScored: number }>(
        `${evalBase}/api/v1/evaluation/admin/merit-preview?scope=${scope}`,
        { headers: staffHeaders },
      );
      if (p.body.totalScored === 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // 1. Candidate A & B submit paid objections (₹100 each) via genuine Candidate JWTs; Cand B also submits an unpaid draft on Q9
    const [objARes, objBRes, objDraftRes] = await Promise.all([
      jsonFetch<{ objection: { id: string; feeInr: number; status: string } }>(
        `${evalBase}/api/v1/evaluation/objections`,
        {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({
            answerKeyId: provisionalKey.body.answerKey.id,
            scope,
            shiftCode: 'SHIFT_1',
            rollNumber: candA.rollNumber,
            questionNo: 3,
            proposedAnswer: 'B',
            rationale: 'Option B is mathematically unique solution for Q3',
          }),
        },
      ),
      jsonFetch<{ objection: { id: string } }>(`${evalBase}/api/v1/evaluation/objections`, {
        method: 'POST',
        headers: headersB,
        body: JSON.stringify({
          answerKeyId: provisionalKey.body.answerKey.id,
          scope,
          shiftCode: 'SHIFT_1',
          rollNumber: candB.rollNumber,
          questionNo: 7,
          proposedAnswer: 'D',
          rationale: 'Testing rejection without refund',
        }),
      }),
      jsonFetch<{ objection: { id: string } }>(`${evalBase}/api/v1/evaluation/objections`, {
        method: 'POST',
        headers: headersB,
        body: JSON.stringify({
          answerKeyId: provisionalKey.body.answerKey.id,
          scope,
          shiftCode: 'SHIFT_1',
          rollNumber: candB.rollNumber,
          questionNo: 9,
          proposedAnswer: 'C',
          rationale: 'Unpaid draft should not resolve or refund',
        }),
      }),
    ]);

    const objAId = objARes.body.objection.id;
    const objBId = objBRes.body.objection.id;
    const objDraftId = objDraftRes.body.objection.id;

    // Pay ₹100 for Cand A twice (concurrent same + distinct idempotency keys) to prove single charge!
    const [payA1, payA2, payA3, payB1] = await Promise.all([
      jsonFetch<{ payment: { amountInr: number; status: string }; deduplicated: boolean }>(
        `${appBase}/api/v1/payments/objections/${objAId}/pay`,
        {
          method: 'POST',
          headers: { ...headersA, 'idempotency-key': `idem-${objAId}` },
          body: JSON.stringify({ candidateId: candAAppId }),
        },
      ),
      jsonFetch<{ payment: { amountInr: number }; deduplicated: boolean }>(
        `${appBase}/api/v1/payments/objections/${objAId}/pay`,
        {
          method: 'POST',
          headers: { ...headersA, 'idempotency-key': `idem-${objAId}` },
          body: JSON.stringify({ candidateId: candAAppId }),
        },
      ),
      jsonFetch<{ payment: { amountInr: number }; deduplicated: boolean }>(
        `${appBase}/api/v1/payments/objections/${objAId}/pay`,
        {
          method: 'POST',
          headers: { ...headersA, 'idempotency-key': `different-${randomUUID()}` },
          body: JSON.stringify({ candidateId: candAAppId }),
        },
      ),
      jsonFetch<{ payment: { amountInr: number; status: string } }>(
        `${appBase}/api/v1/payments/objections/${objBId}/pay`,
        {
          method: 'POST',
          headers: { ...headersB, 'idempotency-key': `idem-${objBId}` },
          body: JSON.stringify({ candidateId: candBAppId }),
        },
      ),
    ]);

    const chargeLedger = await jsonFetch<{
      items: Array<{ applicationId: string; merchantTxnRef: string; captureCount: number }>;
    }>(`${simBase}/simulators/payment/ledger`, { headers: ctrlHeaders });
    const objACaptures = chargeLedger.body.items
      .filter((i) => i.merchantTxnRef === `OBJ-${objAId.replace(/-/g, '').slice(0, 18).toUpperCase()}`)
      .reduce((sum, i) => sum + i.captureCount, 0);

    checks.push({
      name: 'payment:single-100-inr-capture-despite-duplicate-retries',
      passed:
        payA1.body.payment.amountInr === 100 &&
        [payA1.body.deduplicated, payA2.body.deduplicated, payA3.body.deduplicated].filter((d) => !d)
          .length === 1 &&
        payB1.body.payment.amountInr === 100 &&
        objACaptures === 1,
      detail: `objACaptures=${objACaptures}, payStatuses=[${payA1.status},${payA2.status},${payA3.status}]`,
    });

    // Wait for OBJECTION_PAID to transition both objections from PAYMENT_PENDING -> SUBMITTED
    let paidSynced = false;
    const paidDeadline = Date.now() + 15_000;
    while (Date.now() < paidDeadline) {
      const listRes = await jsonFetch<{
        items: Array<{ id: string; status: string; paymentStatus: string }>;
      }>(`${evalBase}/api/v1/evaluation/objections?scope=${scope}`, { headers: staffHeaders });
      const oa = listRes.body.items.find((i) => i.id === objAId);
      const ob = listRes.body.items.find((i) => i.id === objBId);
      if (oa?.status === 'SUBMITTED' && ob?.status === 'SUBMITTED') {
        paidSynced = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    // Attempt resolving unpaid draft -> must return 409
    const unpaidAttempt = await jsonFetch<{ error: string }>(
      `${evalBase}/api/v1/evaluation/objections/${objDraftId}/resolve`,
      {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({ decision: 'UPHELD', resolutionNote: 'Invalid unpaid attempt' }),
      },
    );

    // Uphold A, Reject B
    const [upheldRes, rejectedRes] = await Promise.all([
      jsonFetch<{ objection: { status: string } }>(
        `${evalBase}/api/v1/evaluation/objections/${objAId}/resolve`,
        {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({ decision: 'UPHELD', resolutionNote: 'Verified Q3 option B' }),
        },
      ),
      jsonFetch<{ objection: { status: string } }>(
        `${evalBase}/api/v1/evaluation/objections/${objBId}/resolve`,
        {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({ decision: 'REJECTED', resolutionNote: 'Original Q7 key correct' }),
        },
      ),
    ]);

    checks.push({
      name: 'review:paid-synced-unpaid-blocked-upheld-vs-rejected',
      passed:
        paidSynced &&
        unpaidAttempt.status === 409 &&
        upheldRes.status === 200 &&
        rejectedRes.status === 200,
      detail: `paidSynced=${paidSynced}, unpaidStatus=${unpaidAttempt.status}, upheld=${upheldRes.status}, rejected=${rejectedRes.status}`,
    });

    // Wait for OBJECTION_UPHELD -> application-service refund retry after 503 -> OBJECTION_REFUNDED -> evaluation status REFUNDED
    let refundSyncedOnEval = false;
    const refundDeadline = Date.now() + 20_000;
    while (Date.now() < refundDeadline) {
      const listRes = await jsonFetch<{
        items: Array<{ id: string; paymentStatus: string; refundGatewayId: string | null }>;
      }>(`${evalBase}/api/v1/evaluation/objections?scope=${scope}`, { headers: staffHeaders });
      const oa = listRes.body.items.find((i) => i.id === objAId);
      if (oa?.paymentStatus === 'REFUNDED' && Boolean(oa.refundGatewayId)) {
        refundSyncedOnEval = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    const [gatewayRefundA, gatewayRefundB, appPayA] = await Promise.all([
      jsonFetch<{ totalRefunds: number; items: Array<{ attemptCount: number; amountInr: number }> }>(
        `${simBase}/simulators/payment/refunds?objectionId=${objAId}`,
        { headers: ctrlHeaders },
      ),
      jsonFetch<{ totalRefunds: number }>(
        `${simBase}/simulators/payment/refunds?objectionId=${objBId}`,
        { headers: ctrlHeaders },
      ),
      jsonFetch<{ payment: { status: string }; refund: { amountInr: number } | null }>(
        `${appBase}/api/v1/payments/objections/${objAId}`,
        { headers: ctrlHeaders },
      ),
    ]);

    checks.push({
      name: 'refund:single-100-inr-refund-after-transient-503-zero-for-rejected',
      passed:
        refundSyncedOnEval &&
        gatewayRefundA.body.totalRefunds === 1 &&
        (gatewayRefundA.body.items[0]?.attemptCount ?? 0) >= 2 &&
        gatewayRefundB.body.totalRefunds === 0 &&
        appPayA.body.payment.status === 'REFUNDED' &&
        appPayA.body.refund?.amountInr === 100,
      detail: `refundSynced=${refundSyncedOnEval}, gwRefundsA=${gatewayRefundA.body.totalRefunds}, attempts=${gatewayRefundA.body.items[0]?.attemptCount}, gwRefundsB=${gatewayRefundB.body.totalRefunds}`,
    });

    // Apply upheld objection(s) -> revised Final AnswerKey -> re-scoring updates Candidate A score!
    const revisedRes = await jsonFetch<{
      appliedObjectionCount: number;
      changedQuestions: number[];
      answerKey: { id: string; version: number; stage: string };
    }>(`${evalBase}/api/v1/evaluation/answer-keys/revise-from-upheld`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({
        scope,
        shiftCode: 'SHIFT_1',
        revisionReason: 'Incorporate upheld Q3 objection',
      }),
    });

    let candARescoredUp = false;
    const rescoreDeadline = Date.now() + 20_000;
    while (Date.now() < rescoreDeadline) {
      const diffRes = await jsonFetch<{
        fromVersion?: { keyVersion: number; rawMarks: number };
        toVersion?: { keyVersion: number; rawMarks: number };
        rawDelta?: number;
      }>(`${evalBase}/api/v1/evaluation/admin/sheets/${candA.rollNumber}/score-diff`, {
        headers: staffHeaders,
      });
      if ((diffRes.body.toVersion?.keyVersion ?? 0) >= 2 && (diffRes.body.rawDelta ?? 0) > 0) {
        candARescoredUp = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    checks.push({
      name: 'revision:upheld-linked-to-revised-key-and-rescored',
      passed:
        revisedRes.status === 201 &&
        revisedRes.body.appliedObjectionCount === 1 &&
        revisedRes.body.changedQuestions.includes(3) &&
        revisedRes.body.answerKey.version === 2 &&
        candARescoredUp,
      detail: `applied=${revisedRes.body.appliedObjectionCount}, keyV=${revisedRes.body.answerKey?.version}, rescoredUp=${candARescoredUp}`,
    });
  } finally {
    await jsonFetch(`${simBase}/internal/faults/reset`, {
      method: 'POST',
      headers: ctrlHeaders,
    }).catch(() => undefined);
  }

  return {
    scenario: '9',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
