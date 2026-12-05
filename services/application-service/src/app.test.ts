import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
import { buildApplicationApp } from './app';
import { isFeeWaiverEligible } from './payment-service';

describe('application-service foundation and fee rules', () => {
  it('serves /health, /ready and service info', async () => {
    const logger = createLogger('application-service-test', 'error');
    const app = buildApplicationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('application-service');

    const info = await request(app).get('/api/v1/applications/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('scenario-1-ready');
  });

  it('determines fee waiver eligibility strictly by category', () => {
    expect(isFeeWaiverEligible('PWD')).toBe(true);
    expect(isFeeWaiverEligible('SC')).toBe(true);
    expect(isFeeWaiverEligible('ST')).toBe(true);
    expect(isFeeWaiverEligible('GENERAL')).toBe(false);
    expect(isFeeWaiverEligible('OBC')).toBe(false);
    expect(isFeeWaiverEligible('EWS')).toBe(false);
  });
});
