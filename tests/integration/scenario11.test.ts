import { describe, expect, it } from 'vitest';
import { createSeededPrng } from '../../packages/scenario-runner/src/runner';
import { runScenario11 } from '../../packages/scenario-runner/src/scenarios/scenario11';

describe('Scenario 11: Scoring worker crash recovery (live stack + worker kill)', () => {
  it(
    'resumes chunked re-scoring after hard worker termination with zero gaps, zero duplicates, and preserved v1 scores',
    { timeout: 120_000 },
    async () => {
      const seed = 1142;
      const res = await runScenario11({
        seed,
        rand: createSeededPrng(seed),
        correlationId: `int-scenario11-${Date.now()}`,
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
