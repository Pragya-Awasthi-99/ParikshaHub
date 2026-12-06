import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  createEventEnvelope,
  createLogger,
  eventEnvelopeSchema,
  fetchWithRetry,
  hashPassword,
  InjectableClock,
  isAuthorizedTestControl,
  isTransientNetworkError,
  parseCookies,
  requireInternalServiceAuth,
  resolveInternalServiceToken,
  signAuthToken,
  verifyAuthToken,
  verifyPassword,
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

  it('signs and verifies HS256 auth JWTs, hashes scrypt passwords, and rejects tampering', () => {
    const hashed = hashPassword('StrongPass@2026');
    expect(verifyPassword('StrongPass@2026', hashed)).toBe(true);
    expect(verifyPassword('WrongPass', hashed)).toBe(false);

    const secret = 'test-jwt-secret-key-min-16-chars';
    const token = signAuthToken(
      {
        sub: 'user-1',
        email: 'c@example.test',
        role: 'CANDIDATE',
        fullName: 'Test User',
        candidateId: 'cand-1',
      },
      secret,
      3600,
    );

    const verified = verifyAuthToken(token, secret);
    expect(verified?.role).toBe('CANDIDATE');
    expect(verified?.candidateId).toBe('cand-1');

    // Tampered signature must fail
    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.invalid_sig`;
    expect(verifyAuthToken(tampered, secret)).toBeNull();
    expect(verifyAuthToken(token, 'different-secret-min-16-chars')).toBeNull();

    const parsedCookies = parseCookies(`other=1; parikshahub_session=${encodeURIComponent(token)}`);
    expect(parsedCookies.parikshahub_session).toBe(token);
  });

  it('authorizes production internal service-to-service routes even when test controls are disabled', async () => {
    const logger = createLogger('shared-internal-test', 'error');
    const jwtSecret = 'prod-jwt-secret-minimum-16-chars';
    const internalToken = resolveInternalServiceToken({
      internalServiceToken: 'prod-internal-service-token-16',
      jwtSecret,
    });
    const app = createBaseApp({
      serviceName: 'shared-internal-test',
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
    });
    app.get(
      '/internal/service-call',
      requireInternalServiceAuth({ internalServiceToken: internalToken, jwtSecret }),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    attachNotFoundAndErrorHandlers(app, logger);

    const anon = await request(app).get('/internal/service-call');
    expect(anon.status).toBe(401);

    const wrong = await request(app)
      .get('/internal/service-call')
      .set('x-internal-service-token', 'wrong-token-12345');
    expect(wrong.status).toBe(401);

    const ok = await request(app)
      .get('/internal/service-call')
      .set('x-internal-service-token', internalToken);
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
  });

  it('retries transient ECONNRESET fetch failures boundedly without swallowing AbortError or HTTP errors', async () => {
    const origFetch = globalThis.fetch;
    try {
      const econnresetErr = Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      });
      expect(isTransientNetworkError(econnresetErr)).toBe(true);
      expect(isTransientNetworkError(new Error('Invalid input'))).toBe(false);

      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        if (calls < 3) {
          throw econnresetErr;
        }
        return new globalThis.Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof globalThis.fetch;

      const res = await fetchWithRetry('http://127.0.0.1:49999/test', undefined, {
        maxRetries: 3,
        baseDelayMs: 25,
      });
      expect(calls).toBe(3);
      expect(res.status).toBe(200);

      // Must NOT retry AbortError
      let abortCalls = 0;
      globalThis.fetch = (async () => {
        abortCalls += 1;
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
      }) as typeof globalThis.fetch;

      await expect(
        fetchWithRetry('http://127.0.0.1:49999/abort', undefined, { maxRetries: 3, baseDelayMs: 25 }),
      ).rejects.toThrow('aborted');
      expect(abortCalls).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
