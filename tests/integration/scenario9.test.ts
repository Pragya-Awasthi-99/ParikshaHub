import { describe, expect, it } from 'vitest';
import { createSeededPrng } from '../../packages/scenario-runner/src/runner';
import { runScenario9 } from '../../packages/scenario-runner/src/scenarios/scenario9';

describe('Scenario 9: Answer key objections, duplicate-charge prevention & single refund', () => {
  it(
    'prevents duplicate ₹100 objection charges, recovers from transient refund 503 idempotently, and revises answer key from upheld objections',
    { timeout: 90_000 },
    async () => {
      const seed = 942;
      const res = await runScenario9({
        seed,
        rand: createSeededPrng(seed),
        correlationId: `int-scenario9-${Date.now()}`,
        testControlToken: process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me',
        endpoints: {
          application: process.env.APPLICATION_URL ?? 'http://localhost:4001',
          examination: process.env.EXAMINATION_URL ?? 'http://localhost:4002',
          evaluation: process.env.EVALUATION_URL ?? 'http://localhost:4003',
          result: process.env.RESULT_URL ?? 'http://localhost:4004',
          notification: process.env.NOTIFICATION_URL ?? 'http://localhost:4005',
          simulators: process.env.SIMULATORS_URL ?? 'http://localhost:4010',
        },
      });
      expect(res.checks.every((c) => c.passed), JSON.stringify(res.checks, null, 2)).toBe(true);
      expect(res.passed).toBe(true);
    },
  );
});
