import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '@parikshahub/shared';
import { buildSimulatorsApp } from './app';

describe('simulators foundation', () => {
  it('gates fault-injection endpoints behind authorized test controls', async () => {
    const logger = createLogger('simulators-test', 'error');
    const app = buildSimulatorsApp({
      logger,
      departmentWebhookSecret: 'secret',
      smsRateLimitPerSec: 100,
      testControls: { enableTestControls: true, testControlToken: 'sim-test-token-123' },
    });

    const unauth = await request(app).get('/internal/faults');
    expect(unauth.status).toBe(401);

    const auth = await request(app)
      .get('/internal/faults')
      .set('x-test-control-token', 'sim-test-token-123');
    expect(auth.status).toBe(200);
    expect(auth.body.sms.rateLimitPerSec).toBe(100);
  });
});
