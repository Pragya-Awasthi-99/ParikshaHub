import { describe, expect, it } from 'vitest';
import { jsonFetch, loginStaff, type Opt } from '../../packages/scenario-runner/src/scenarios/eval-helpers';

describe('Scale Benchmark: Scenario 9 — 12,000 Answer Key Objections Ingestion & Query Performance', () => {
  it(
    'ingests 12,000 paid objections into isolated scope cleanly and paginates queries within latency budget',
    { timeout: 90_000 },
    async () => {
      const appUrl = process.env.APPLICATION_URL ?? 'http://localhost:4001';
      const evalUrl = process.env.EVALUATION_URL ?? 'http://localhost:4003';
      const token = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';
      const evalToken = await loginStaff(appUrl, 'evaluator@parikshahub.test', 'Evaluator@2026');
      const scope = `SC9-12K-${Date.now().toString(36).toUpperCase()}`;

      const staffHeaders = {
        'content-type': 'application/json',
        authorization: `Bearer ${evalToken}`,
      };
      const keyRes = await jsonFetch<{ answerKey: { id: string } }>(
        `${evalUrl}/api/v1/evaluation/answer-keys`,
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
      expect(keyRes.status).toBe(201);

      const started = Date.now();
      const bulkRes = await jsonFetch<{ inserted: number }>(
        `${evalUrl}/internal/evaluation/objections/bulk`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-test-control-token': token,
          },
          body: JSON.stringify({
            scope,
            shiftCode: 'SHIFT_1',
            answerKeyId: keyRes.body.answerKey.id,
            count: 12_000,
            seed: 9,
            paid: true,
          }),
        },
      );
      const insertElapsedMs = Date.now() - started;

      expect(bulkRes.status).toBe(201);
      expect(bulkRes.body.inserted).toBe(12_000);

      const qStart = Date.now();
      const listRes = await jsonFetch<{ totalCount: number; items: Array<{ feeInr: number; paymentStatus: string }> }>(
        `${evalUrl}/api/v1/evaluation/objections?scope=${scope}&limit=50&page=1`,
        { headers: staffHeaders },
      );
      const queryMs = Date.now() - qStart;

      expect(listRes.status).toBe(200);
      expect(listRes.body.totalCount).toBe(12_000);
      expect(listRes.body.items).toHaveLength(50);
      expect(listRes.body.items.every((i) => i.feeInr === 100 && i.paymentStatus === 'PAID')).toBe(true);
      expect(queryMs).toBeLessThan(3000);
      console.log(
        `[SCALE S9 12K] inserted=${bulkRes.body.inserted} in ${insertElapsedMs}ms, paginatedQueryMs=${queryMs}ms`,
      );
    },
  );
});
