import { describe, expect, it } from 'vitest';
import { createSeededPrng } from '../../packages/scenario-runner/src/runner';
import { runScenario16 } from '../../packages/scenario-runner/src/scenarios/scenario16';

describe('Scenario 16: Corrupt answer sheet isolation, DLQ routing & operator alerting', () => {
  it(
    'isolates corrupt images to DLQ without blocking healthy sheets, creates operator alert, and blocks premature normalisation',
    { timeout: 90_000 },
    async () => {
      const seed = 1642;
      const res = await runScenario16({
        seed,
        rand: createSeededPrng(seed),
        correlationId: `int-scenario16-${Date.now()}`,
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
