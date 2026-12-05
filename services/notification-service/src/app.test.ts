import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
import { buildNotificationApp } from './app';

describe('notification-service foundation', () => {
  it('serves /health and service info', async () => {
    const logger = createLogger('notification-service-test', 'error');
    const app = buildNotificationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('notification-service');

    const info = await request(app).get('/api/v1/notifications/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('foundation-ready');
  });
});
