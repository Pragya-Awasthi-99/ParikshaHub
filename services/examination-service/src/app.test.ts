import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
import { buildExaminationApp } from './app';

describe('examination-service foundation', () => {
  it('serves /health and service info', async () => {
    const logger = createLogger('examination-service-test', 'error');
    const app = buildExaminationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('examination-service');

    const info = await request(app).get('/api/v1/examination/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('foundation-ready');
  });
});
