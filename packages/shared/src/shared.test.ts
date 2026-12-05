import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  createEventEnvelope,
  createLogger,
  eventEnvelopeSchema,
  InjectableClock,
  isAuthorizedTestControl,
} from './index';

describe('@parikshahub/shared foundation', () => {
  it('validates created event envelopes', () => {
    const env = createEventEnvelope({
      eventType: 'system.smoke.ping',
      schemaVersion: 1,
      correlationId: 'corr-123',
      producer: 'test-suite',
      aggregateId: 'agg-1',
      payload: { pingId: 'p-1', originService: 'test-suite' },
    });

    const parsed = eventEnvelopeSchema.parse(env);
    expect(parsed.correlationId).toBe('corr-123');
    expect(parsed.schemaVersion).toBe(1);
  });

  it('rejects unauthorized test-control requests', () => {
    expect(
      isAuthorizedTestControl('any-token', {
        enableTestControls: false,
        testControlToken: 'super-secret-token',
      }).allowed,
    ).toBe(false);

    expect(
      isAuthorizedTestControl('wrong-token', {
        enableTestControls: true,
        testControlToken: 'super-secret-token',
      }).allowed,
    ).toBe(false);

    expect(
      isAuthorizedTestControl('super-secret-token', {
        enableTestControls: true,
        testControlToken: 'super-secret-token',
      }).allowed,
    ).toBe(true);
  });

  it('propagates correlation IDs and checks /health and /ready', async () => {
    const logger = createLogger('shared-test', 'error');
    const clock = new InjectableClock('virtual');
    const app = createBaseApp({
      serviceName: 'shared-test',
      logger,
      clock,
      testControls: { enableTestControls: true, testControlToken: 'test-token-1234' },
      readinessChecks: [{ name: 'mock', check: async () => true }],
    });
    attachNotFoundAndErrorHandlers(app, logger);

    const health = await request(app).get('/health').set('x-correlation-id', 'cid-42');
    expect(health.status).toBe(200);
    expect(health.headers['x-correlation-id']).toBe('cid-42');
    expect(health.body.correlationId).toBe('cid-42');

    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');

    const deniedClock = await request(app)
      .post('/internal/clock/set')
      .send({ now: '2026-12-06T10:00:00.000Z' });
    expect(deniedClock.status).toBe(401);

    const allowedClock = await request(app)
      .post('/internal/clock/set')
      .set('x-test-control-token', 'test-token-1234')
      .send({ now: '2026-12-06T10:00:00.000Z' });
    expect(allowedClock.status).toBe(200);
    expect(allowedClock.body.now).toBe('2026-12-06T10:00:00.000Z');
  });
});
