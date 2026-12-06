import { describe, expect, it } from 'vitest';
import { createSeededPrng } from '../../packages/scenario-runner/src/runner';
import { runScenario3 } from '../../packages/scenario-runner/src/scenarios/scenario3';

describe('Scenario 3: Centre cancellation (900 candidates) & minimal reallocation', () => {
  it(
    'reallocates all 900 affected candidates without disturbing unaffected centres, preserves accessibility, invalidates old QR cards, and reissues priority cards',
    { timeout: 120_000 },
    async () => {
      const seed = 342;
      const res = await runScenario3({
        seed,
        rand: createSeededPrng(seed),
        correlationId: `int-scenario3-${Date.now()}`,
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
