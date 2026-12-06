import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createLogger, InjectableClock, signAuthToken } from '@parikshahub/shared';
import { buildResultApp } from './app';
import { ResultDomainError, type ResultProjectionService } from './result-service';

describe('result-service foundation & publication guard', () => {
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
    expect(info.body.status).toBe('scenario-10-ready');
  });

  it('requires genuine CONTROLLER JWT to publish and blocks unauthenticated or unpublished reads', async () => {
    const logger = createLogger('result-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const mockSvc = {
      publishResultRun: vi.fn().mockResolvedValue({ id: 'pub-1', status: 'PUBLISHED' }),
      getCandidateResultByRoll: vi
        .fn()
        .mockRejectedValueOnce(new ResultDomainError(403, 'Results have not been published yet'))
        .mockResolvedValueOnce({ published: true, rollNumber: 'R1', meritRank: 1 }),
    } as unknown as ResultProjectionService;

    const app = buildResultApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: true, testControlToken: 'tok-1' },
      jwtSecret,
      readinessChecks: [{ name: 'db', check: async () => true }],
      resultService: mockSvc,
    });

    const forgedPub = await request(app)
      .post('/api/v1/results/publications/publish')
      .set('x-admin-role', 'CONTROLLER')
      .send({ scope: 'GLOBAL' });
    expect(forgedPub.status).toBe(401);

    const unauthRead = await request(app).get('/api/v1/results/by-roll/R1');
    expect(unauthRead.status).toBe(401);

    const candToken = signAuthToken(
      { sub: 'c1', email: 'c@t.test', role: 'CANDIDATE', fullName: 'C', candidateId: 'c1' },
      jwtSecret,
    );
    const unpublishedRead = await request(app)
      .get('/api/v1/results/by-roll/R1')
      .set('authorization', `Bearer ${candToken}`);
    expect(unpublishedRead.status).toBe(403);

    const ctrlToken = signAuthToken(
      { sub: 's1', email: 'ctrl@t.test', role: 'CONTROLLER', fullName: 'Ctrl' },
      jwtSecret,
    );
    const controllerPub = await request(app)
      .post('/api/v1/results/publications/publish')
      .set('authorization', `Bearer ${ctrlToken}`)
      .send({ scope: 'GLOBAL' });
    expect(controllerPub.status).toBe(200);

    const publishedRead = await request(app)
      .get('/api/v1/results/by-roll/R1')
      .set('authorization', `Bearer ${candToken}`);
    expect(publishedRead.status).toBe(200);
    expect(publishedRead.body.published).toBe(true);
  });

  it('requires test-control token on /internal/results/publish-due', async () => {
    const logger = createLogger('result-service-test', 'error');
    const mockSvc = {
      publishDueScheduledRuns: vi.fn().mockResolvedValue(['pub-1']),
    } as unknown as ResultProjectionService;

    const app = buildResultApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: true, testControlToken: 'test-control-token-1234' },
      readinessChecks: [{ name: 'db', check: async () => true }],
      resultService: mockSvc,
    });

    const unauth = await request(app).post('/internal/results/publish-due');
    expect(unauth.status).toBe(401);

    const ok = await request(app)
      .post('/internal/results/publish-due')
      .set('x-test-control-token', 'test-control-token-1234');
    expect(ok.status).toBe(200);
    expect(ok.body.promotedCount).toBe(1);
  });

  it('allows internal publication recipient export with test controls disabled using internal service token', async () => {
    const logger = createLogger('result-service-test', 'error');
    const internalToken = 'internal-service-secret-16chars';
    const mockSvc = {
      getPublicationRecipients: async (id: string) => ({
        publicationRunId: id,
        recipients: [{ candidateId: 'cand-1', rollNumber: 'R1', meritRank: 1, normalisedMarks: 95 }],
      }),
    } as unknown as ResultProjectionService;

    const app = buildResultApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret: 'test-jwt-secret-123456',
      internalServiceToken: internalToken,
      readinessChecks: [{ name: 'db', check: async () => true }],
      resultService: mockSvc,
    });

    const unauth = await request(app).get('/internal/results/publications/pub-1/recipients');
    expect(unauth.status).toBe(401);

    const ok = await request(app)
      .get('/internal/results/publications/pub-1/recipients')
      .set('x-internal-service-token', internalToken);
    expect(ok.status).toBe(200);
    expect(ok.body.recipients).toHaveLength(1);
  });
});
