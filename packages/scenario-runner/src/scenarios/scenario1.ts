import type { ScenarioContext, ScenarioResult } from '../runner';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

export async function runScenario1(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const suffix = `${Date.now().toString(36)}-${Math.floor(ctx.rand() * 1_000_000_000).toString(36)}`;
  const appBase = ctx.endpoints.application;
  const simBase = ctx.endpoints.simulators;
  const authHeaders = {
    'content-type': 'application/json',
    'x-correlation-id': ctx.correlationId,
    'x-test-control-token': ctx.testControlToken,
  };

  try {
    // 1. Reset simulator faults & set deterministic virtual clock baseline
    await jsonFetch(`${simBase}/internal/faults/reset`, {
      method: 'POST',
      headers: authHeaders,
    });
    const t0 = '2026-12-06T09:00:00.000Z';
    const clockSet0 = await jsonFetch<{ now: string }>(`${appBase}/internal/clock/set`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ now: t0 }),
    });
    checks.push({
      name: 'clock:baseline-set',
      passed: clockSet0.status === 200 && clockSet0.body.now === t0,
      detail: `Virtual time = ${clockSet0.body.now}`,
    });

    // 2. Fee waiver candidate (PWD) -> ₹0 and immediate CONFIRMED + OutboxEvent
    const waiverCand = await jsonFetch<{ id: string }>(`${appBase}/api/v1/candidates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        email: `waiver-${ctx.seed}-${suffix}@example.test`,
        phone: '9000000001',
        fullName: 'Asha Waiver Candidate',
        dob: '1998-05-14',
        category: 'PWD',
        requiresGroundFloor: true,
        requiresScribe: false,
      }),
    });
    const waiverApp = await jsonFetch<{
      id: string;
      feeAmountInr: number;
      feeWaiverEligible: boolean;
      status: string;
    }>(`${appBase}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        candidateId: waiverCand.body.id,
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
      }),
    });
    checks.push({
      name: 'fee-waiver:pwd-eligible-confirmed',
      passed:
        waiverApp.status === 201 &&
        waiverApp.body.feeWaiverEligible === true &&
        waiverApp.body.feeAmountInr === 0 &&
        waiverApp.body.status === 'CONFIRMED',
      detail: `status=${waiverApp.body.status}, fee=${waiverApp.body.feeAmountInr}`,
    });

    // 3. Fee-paying candidate (GENERAL) -> ₹500
    const cand = await jsonFetch<{ id: string }>(`${appBase}/api/v1/candidates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        email: `s1-${ctx.seed}-${suffix}@example.test`,
        phone: '9000000002',
        fullName: 'Ravi Scenario One',
        dob: '1997-08-20',
        category: 'GENERAL',
      }),
    });
    const app = await jsonFetch<{
      id: string;
      feeAmountInr: number;
      status: string;
    }>(`${appBase}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        candidateId: cand.body.id,
        districtPref1: 'D01',
        districtPref2: 'D04',
        districtPref3: 'D05',
      }),
    });
    checks.push({
      name: 'application:fee-500-pending',
      passed:
        app.status === 201 &&
        app.body.feeAmountInr === 500 &&
        app.body.status === 'PAYMENT_PENDING',
      detail: `status=${app.body.status}, fee=${app.body.feeAmountInr}`,
    });

    // 4. Inject gateway timeout on first attempt
    await jsonFetch(`${simBase}/internal/faults`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        payment: {
          timeoutFirstAttempt: true,
          timeoutDelayMs: 2200,
          timeoutResponseCode: 504,
          duplicateCallbackCount: 1,
          disagreeStatusVsCallback: false,
        },
      }),
    });

    // Initiate payment -> expect 202 PENDING_GATEWAY (no panic, no second charge)
    const payAttempt1 = await jsonFetch<{
      paymentIntent: { id: string; merchantTxnRef: string; status: string };
    }>(`${appBase}/api/v1/applications/${app.body.id}/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': ctx.correlationId,
        'idempotency-key': `idem-${ctx.seed}-${suffix}-a`,
      },
    });
    const merchantTxnRef = payAttempt1.body.paymentIntent.merchantTxnRef;
    checks.push({
      name: 'payment:timeout-held-pending-no-recharge',
      passed:
        payAttempt1.status === 202 &&
        payAttempt1.body.paymentIntent.status === 'PENDING_GATEWAY',
      detail: `HTTP ${payAttempt1.status}, intent=${payAttempt1.body.paymentIntent.status}`,
    });

    // 5. Deliver Callback #1 (CAPTURED)
    const cb1 = await jsonFetch<{
      deliveries: Array<{ deliveryId: string; responseStatus: number; responseBody: { outcome?: string } }>;
    }>(`${simBase}/simulators/payment/callbacks/send`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        merchantTxnRef,
        status: 'CAPTURED',
        deliveryId: `cb1-${ctx.seed}-${suffix}`,
      }),
    });
    checks.push({
      name: 'callback-1:applied-and-confirmed',
      passed:
        cb1.status === 200 &&
        cb1.body.deliveries[0]?.responseStatus === 200 &&
        cb1.body.deliveries[0]?.responseBody?.outcome === 'APPLIED',
      detail: `outcome=${cb1.body.deliveries[0]?.responseBody?.outcome}`,
    });

    // 6. Advance virtual clock +1 hour (simulate 1-hour delayed duplicate callback)
    const tPlus1Hour = '2026-12-06T10:00:00.000Z';
    await jsonFetch(`${appBase}/internal/clock/set`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ now: tPlus1Hour }),
    });

    // Send duplicate callback #2 with a DIFFERENT deliveryId 1 hour later
    const cb2 = await jsonFetch<{
      deliveries: Array<{
        deliveryId: string;
        responseStatus: number;
        responseBody: { deduplicated?: boolean; outcome?: string };
      }>;
    }>(`${simBase}/simulators/payment/callbacks/send`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        merchantTxnRef,
        status: 'CAPTURED',
        deliveryId: `cb2-1hr-late-${ctx.seed}-${suffix}`,
      }),
    });
    checks.push({
      name: 'callback-2:1hr-late-deduplicated',
      passed:
        cb2.status === 200 &&
        cb2.body.deliveries[0]?.responseBody?.deduplicated === true &&
        cb2.body.deliveries[0]?.responseBody?.outcome === 'DEDUPLICATED',
      detail: `deduplicated=${cb2.body.deliveries[0]?.responseBody?.deduplicated}`,
    });

    // 7. Also try a duplicate payment request with a brand-new Idempotency-Key -> must be rejected (409)
    const dupPay = await jsonFetch<{ error?: string }>(
      `${appBase}/api/v1/applications/${app.body.id}/payments`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-correlation-id': ctx.correlationId,
          'idempotency-key': `idem-${ctx.seed}-${suffix}-b`,
        },
      },
    );
    checks.push({
      name: 'payment:post-capture-retry-blocked',
      passed: dupPay.status === 409,
      detail: `HTTP ${dupPay.status}`,
    });

    // 8. Verify Invariant 1 in Application DB + Gateway Ledger + Outbox
    const appDetails = await jsonFetch<{
      status: string;
      confirmedAt: string;
      paymentIntents: Array<{
        status: string;
        capturedAt: string;
        callbacks: Array<{ outcome: string; receivedAt: string }>;
      }>;
      outboxEvents: Array<{ id: string; eventType: string; status: string }>;
    }>(`${appBase}/api/v1/applications/${app.body.id}`);

    const ledger = await jsonFetch<{ totalCaptures: number }>(
      `${simBase}/simulators/payment/ledger?applicationId=${app.body.id}`,
      { headers: authHeaders },
    );

    // Wait briefly up to 2s for OutboxRelay to mark event PUBLISHED
    let outboxPublished =
      appDetails.body.outboxEvents[0]?.status === 'PUBLISHED';
    if (!outboxPublished) {
      await new Promise((r) => setTimeout(r, 1000));
      const refreshed = await jsonFetch<{
        outboxEvents: Array<{ status: string }>;
      }>(`${appBase}/api/v1/applications/${app.body.id}`);
      outboxPublished = refreshed.body.outboxEvents[0]?.status === 'PUBLISHED';
    }

    const cbTimestamps = appDetails.body.paymentIntents[0]?.callbacks ?? [];
    checks.push({
      name: 'invariant-1:single-capture-single-outbox-virtual-timestamps',
      passed:
        appDetails.body.status === 'CONFIRMED' &&
        appDetails.body.paymentIntents.length === 1 &&
        ledger.body.totalCaptures === 1 &&
        appDetails.body.outboxEvents.length === 1 &&
        outboxPublished &&
        cbTimestamps[0]?.receivedAt === t0 &&
        cbTimestamps[1]?.receivedAt === tPlus1Hour,
      detail: `captures=${ledger.body.totalCaptures}, outbox=${appDetails.body.outboxEvents.length} (published=${outboxPublished}), cb1=${cbTimestamps[0]?.receivedAt}, cb2=${cbTimestamps[1]?.receivedAt}`,
    });

    // 9. Test conflicting callback (FAILED) vs status query (CAPTURED) reconciliation
    await jsonFetch(`${simBase}/internal/faults`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        payment: {
          timeoutFirstAttempt: true,
          timeoutDelayMs: 2200,
          disagreeStatusVsCallback: false,
          statusQueryOverride: 'CAPTURED',
        },
      }),
    });

    const candConflict = await jsonFetch<{ id: string }>(`${appBase}/api/v1/candidates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        email: `s1-conflict-${ctx.seed}-${suffix}@example.test`,
        phone: '9000000003',
        fullName: 'Meera Conflict Check',
        dob: '1999-01-11',
        category: 'OBC',
      }),
    });
    const appConflict = await jsonFetch<{ id: string }>(`${appBase}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        candidateId: candConflict.body.id,
        districtPref1: 'D02',
        districtPref2: 'D03',
        districtPref3: 'D04',
      }),
    });
    const payConflict = await jsonFetch<{
      paymentIntent: { merchantTxnRef: string };
    }>(`${appBase}/api/v1/applications/${appConflict.body.id}/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': ctx.correlationId,
        'idempotency-key': `idem-conflict-${ctx.seed}-${suffix}`,
      },
    });
    const cbConflict = await jsonFetch<{
      outcome: string;
      paymentIntent: { status: string; reconciliationNote?: string };
    }>(`${appBase}/api/v1/payments/callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        deliveryId: `cb-conflict-${ctx.seed}-${suffix}`,
        merchantTxnRef: payConflict.body.paymentIntent.merchantTxnRef,
        status: 'FAILED',
        amountInr: 500,
      }),
    });
    checks.push({
      name: 'reconciliation:conflicting-failed-callback-vs-captured-status',
      passed:
        cbConflict.status === 200 &&
        cbConflict.body.outcome === 'CONFLICT_RECONCILED' &&
        cbConflict.body.paymentIntent.status === 'CAPTURED',
      detail: `outcome=${cbConflict.body.outcome}, status=${cbConflict.body.paymentIntent.status}, note=${cbConflict.body.paymentIntent.reconciliationNote}`,
    });
  } finally {
    await jsonFetch(`${simBase}/internal/faults/reset`, {
      method: 'POST',
      headers: authHeaders,
    }).catch(() => undefined);
    await jsonFetch(`${appBase}/internal/clock/reset`, {
      method: 'POST',
      headers: authHeaders,
    }).catch(() => undefined);
  }

  return {
    scenario: '1',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
