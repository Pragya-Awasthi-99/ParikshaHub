import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
import { buildResultApp } from './app';

describe('result-service foundation', () => {
  it('serves /health and service info', async () => {
    const logger = createLogger('result-service-test', 'error');
    const app = buildResultApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('result-service');

    const info = await request(app).get('/api/v1/results/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('foundation-ready');
  });
});
