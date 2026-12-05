import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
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

  it('requires CONTROLLER auth to publish and blocks unpublished candidate result access', async () => {
    const logger = createLogger('result-service-test', 'error');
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
      readinessChecks: [{ name: 'db', check: async () => true }],
      resultService: mockSvc,
    });

    const forbiddenPub = await request(app)
      .post('/api/v1/results/publications/publish')
      .send({ scope: 'GLOBAL' });
    expect(forbiddenPub.status).toBe(403);

    const unpublishedRead = await request(app).get('/api/v1/results/by-roll/R1');
    expect(unpublishedRead.status).toBe(403);

    const controllerPub = await request(app)
      .post('/api/v1/results/publications/publish')
      .set('x-admin-role', 'CONTROLLER')
      .send({ scope: 'GLOBAL' });
    expect(controllerPub.status).toBe(200);

    const publishedRead = await request(app).get('/api/v1/results/by-roll/R1');
    expect(publishedRead.status).toBe(200);
    expect(publishedRead.body.published).toBe(true);
  });
});
