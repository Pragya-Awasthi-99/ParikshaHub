import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock, signAuthToken } from '@parikshahub/shared';
import { buildApplicationApp } from './app';
import { detectImageMime, isFeeWaiverEligible } from './payment-service';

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
    expect(info.body.status).toBe('integrated-auth-ready');
  });

  it('requires genuine CONTROLLER JWT on summary and rejects forged headers', async () => {
    const logger = createLogger('application-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const app = buildApplicationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      readinessChecks: [{ name: 'db', check: async () => true }],
      paymentService: {
        getDashboardSummary: async () => ({ totalCandidates: 4, confirmedApplications: 3 }),
      } as never,
    });

    const forged = await request(app)
      .get('/api/v1/applications/summary')
      .set('x-admin-role', 'CONTROLLER');
    expect(forged.status).toBe(401);

    const candToken = signAuthToken(
      { sub: 'c1', email: 'c@t.test', role: 'CANDIDATE', fullName: 'C', candidateId: 'c1' },
      jwtSecret,
    );
    const forbidden = await request(app)
      .get('/api/v1/applications/summary')
      .set('authorization', `Bearer ${candToken}`);
    expect(forbidden.status).toBe(403);

    const ctrlToken = signAuthToken(
      { sub: 's1', email: 'ctrl@t.test', role: 'CONTROLLER', fullName: 'Ctrl' },
      jwtSecret,
    );
    const ok = await request(app)
      .get('/api/v1/applications/summary')
      .set('authorization', `Bearer ${ctrlToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.totalCandidates).toBe(4);
  });

  it('determines fee waiver eligibility strictly by category', () => {
    expect(isFeeWaiverEligible('PWD')).toBe(true);
    expect(isFeeWaiverEligible('SC')).toBe(true);
    expect(isFeeWaiverEligible('ST')).toBe(true);
    expect(isFeeWaiverEligible('GENERAL')).toBe(false);
    expect(isFeeWaiverEligible('OBC')).toBe(false);
    expect(isFeeWaiverEligible('EWS')).toBe(false);
  });

  it('validates PNG and JPEG magic bytes for photo uploads', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const txt = Buffer.from('not-an-image');

    expect(detectImageMime(png)).toBe('image/png');
    expect(detectImageMime(jpg)).toBe('image/jpeg');
    expect(detectImageMime(txt)).toBeNull();
  });
});
