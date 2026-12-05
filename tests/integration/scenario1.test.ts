import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const APP_URL = process.env.APPLICATION_URL ?? 'http://localhost:4001';
const SIM_URL = process.env.SIMULATORS_URL ?? 'http://localhost:4010';
const TOKEN = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';

describe('Scenario 1: Payment reliability & Invariant 1 (live stack)', () => {
  it('handles concurrent payment retries, gateway timeouts, 1hr-late duplicate callbacks, and status conflicts with exactly 1 capture', async () => {
    const tag = randomUUID().slice(0, 8);
    const authHeaders = {
      'content-type': 'application/json',
      'x-test-control-token': TOKEN,
    };

    await fetch(`${SIM_URL}/internal/faults/reset`, { method: 'POST', headers: authHeaders });
    await fetch(`${APP_URL}/internal/clock/set`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ now: '2026-12-06T08:00:00.000Z' }),
    });

    try {
      // 1. Register candidate & submit application
      const candRes = await fetch(`${APP_URL}/api/v1/candidates`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `int-s1-${tag}@example.test`,
          phone: '9876543210',
          fullName: 'Integration Candidate',
          dob: '1997-04-12',
          category: 'GENERAL',
        }),
      });
      expect(candRes.status).toBe(201);
      const cand = (await candRes.json()) as { id: string };

      const appRes = await fetch(`${APP_URL}/api/v1/applications`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          candidateId: cand.id,
          districtPref1: 'D01',
          districtPref2: 'D02',
          districtPref3: 'D03',
        }),
      });
      expect(appRes.status).toBe(201);
      const application = (await appRes.json()) as { id: string; feeAmountInr: number };
      expect(application.feeAmountInr).toBe(500);

      // 2. Enable timeout on first attempt
      await fetch(`${SIM_URL}/internal/faults`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          payment: { timeoutFirstAttempt: true, timeoutDelayMs: 2200, timeoutResponseCode: 504 },
        }),
      });

      // 3. Fire 4 concurrent payment requests with DIFFERENT idempotency keys
      const responses = await Promise.all(
        [1, 2, 3, 4].map((i) =>
          fetch(`${APP_URL}/api/v1/applications/${application.id}/payments`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'idempotency-key': `concurrent-k-${tag}-${i}`,
            },
          }),
        ),
      );
      const statuses = responses.map((r) => r.status);
      // Every call returns either 202 (timeout/pending) or 200 (reconciled captured), never 500
      for (const s of statuses) {
        expect([200, 202]).toContain(s);
      }

      // 4. Verify simulator ledger recorded only ONE gateway order / capture
      const ledgerRes = await fetch(
        `${SIM_URL}/simulators/payment/ledger?applicationId=${application.id}`,
        { headers: authHeaders },
      );
      const ledger = (await ledgerRes.json()) as {
        count: number;
        totalCaptures: number;
        items: Array<{ merchantTxnRef: string }>;
      };
      expect(ledger.count).toBe(1);
      expect(ledger.totalCaptures).toBe(1);

      const merchantTxnRef = ledger.items[0]!.merchantTxnRef;

      // 5. Deliver duplicate callbacks (1 immediate, 1 simulated 1 hour later)
      const cb1 = await fetch(`${APP_URL}/api/v1/payments/callback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          deliveryId: `int-cb1-${tag}`,
          merchantTxnRef,
          status: 'CAPTURED',
          amountInr: 500,
        }),
      });
      expect(cb1.status).toBe(200);

      await fetch(`${APP_URL}/internal/clock/set`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ now: '2026-12-06T09:00:00.000Z' }),
      });

      const cb2 = await fetch(`${APP_URL}/api/v1/payments/callback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          deliveryId: `int-cb2-${tag}`,
          merchantTxnRef,
          status: 'CAPTURED',
          amountInr: 500,
        }),
      });
      expect(cb2.status).toBe(200);
      const cb2Body = (await cb2.json()) as { deduplicated: boolean };
      expect(cb2Body.deduplicated).toBe(true);

      // 6. Verify single outbox event & single intent in application-service
      const finalAppRes = await fetch(`${APP_URL}/api/v1/applications/${application.id}`);
      const finalApp = (await finalAppRes.json()) as {
        status: string;
        paymentIntents: Array<{ id: string }>;
        outboxEvents: Array<{ eventType: string }>;
      };
      expect(finalApp.status).toBe('CONFIRMED');
      expect(finalApp.paymentIntents).toHaveLength(1);
      expect(finalApp.outboxEvents).toHaveLength(1);
      expect(finalApp.outboxEvents[0]?.eventType).toBe('application.payment.confirmed');
    } finally {
      await fetch(`${SIM_URL}/internal/faults/reset`, { method: 'POST', headers: authHeaders });
      await fetch(`${APP_URL}/internal/clock/reset`, { method: 'POST', headers: authHeaders });
    }
  });
});
