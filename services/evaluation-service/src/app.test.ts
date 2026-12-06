import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createLogger, InjectableClock, signAuthToken } from '@parikshahub/shared';
import { buildEvaluationApp } from './app';
import {
  EvalDomainError,
  isValidImageMagic,
  type SheetIngestionService,
  sha256Hex,
} from './ingestion-service';

describe('evaluation-service foundation & sheet ingestion routes', () => {
  it('serves /health and service info', async () => {
    const logger = createLogger('evaluation-service-test', 'error');
    const app = buildEvaluationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('evaluation-service');

    const info = await request(app).get('/api/v1/evaluation/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('scenario-10-ready');
  });

  it('computes sha256 digests and validates PNG/JPEG magic bytes', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
    const txt = Buffer.from('not-an-image', 'utf8');

    expect(isValidImageMagic(png)).toBe(true);
    expect(isValidImageMagic(jpg)).toBe(true);
    expect(isValidImageMagic(txt)).toBe(false);
    expect(sha256Hex(png)).toHaveLength(64);
    expect(sha256Hex(png)).toBe(sha256Hex(Buffer.from(png)));
  });

  it('returns 201 for new batch, 200 for resumed batch, 200 for deduplicated sheet, and maps domain errors', async () => {
    const logger = createLogger('evaluation-service-test', 'error');
    const mockSvc = {
      initBatchSession: vi
        .fn()
        .mockResolvedValueOnce({
          session: { id: 'batch-1', batchKey: 'K1', status: 'UPLOADING' },
          resumed: false,
          duplicateOfBatchId: null,
          uploadedRollNumbers: [],
          uploadedCount: 0,
        })
        .mockResolvedValueOnce({
          session: { id: 'batch-1', batchKey: 'K1', status: 'UPLOADING' },
          resumed: true,
          duplicateOfBatchId: null,
          uploadedRollNumbers: ['2026-C1-0001'],
          uploadedCount: 1,
        }),
      uploadSheet: vi
        .fn()
        .mockResolvedValueOnce({
          outcome: 'STORED',
          deduplicated: false,
          answerSheetId: 'sheet-1',
          rollNumber: '2026-C1-0001',
        })
        .mockResolvedValueOnce({
          outcome: 'DEDUPLICATED_CROSS_BATCH',
          deduplicated: true,
          answerSheetId: 'sheet-1',
          rollNumber: '2026-C1-0001',
        }),
      commitSheetChunks: vi
        .fn()
        .mockRejectedValueOnce(
          new EvalDomainError(409, 'Missing chunks for sheet commit', {
            missingChunkIndices: [1, 2],
          }),
        ),
    } as unknown as SheetIngestionService;

    const app = buildEvaluationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
      ingestionService: mockSvc,
    });

    const badInit = await request(app).post('/api/v1/evaluation/batches/init').send({ hubCode: 'H' });
    expect(badInit.status).toBe(400);

    const firstInit = await request(app).post('/api/v1/evaluation/batches/init').send({
      hubCode: 'HUB-1',
      batchKey: 'BATCH-K1',
      centreCode: 'C1',
      shiftCode: 'SHIFT-1',
      expectedCount: 2,
    });
    expect(firstInit.status).toBe(201);
    expect(firstInit.body.resumed).toBe(false);

    const resumeInit = await request(app).post('/api/v1/evaluation/batches/init').send({
      hubCode: 'HUB-1',
      batchKey: 'BATCH-K1',
      centreCode: 'C1',
      shiftCode: 'SHIFT-1',
      expectedCount: 2,
    });
    expect(resumeInit.status).toBe(200);
    expect(resumeInit.body.resumed).toBe(true);
    expect(resumeInit.body.uploadedRollNumbers).toEqual(['2026-C1-0001']);

    const sha = sha256Hex(Buffer.from('mock'));
    const storeRes = await request(app).post('/api/v1/evaluation/batches/batch-1/sheets').send({
      rollNumber: '2026-C1-0001',
      sequenceNo: 1,
      imageSha256: sha,
      imageBase64: Buffer.from('mock-image-bytes').toString('base64'),
    });
    expect(storeRes.status).toBe(201);

    const dedupeRes = await request(app).post('/api/v1/evaluation/batches/batch-1/sheets').send({
      rollNumber: '2026-C1-0001',
      sequenceNo: 1,
      imageSha256: sha,
      imageBase64: Buffer.from('mock-image-bytes').toString('base64'),
    });
    expect(dedupeRes.status).toBe(200);
    expect(dedupeRes.body.deduplicated).toBe(true);

    const missingChunks = await request(app)
      .post('/api/v1/evaluation/batches/batch-1/sheets/2026-C1-0002/commit')
      .send({ sequenceNo: 2, imageSha256: sha });
    expect(missingChunks.status).toBe(409);
    expect(missingChunks.body.details.missingChunkIndices).toEqual([1, 2]);
  });

  it('blocks unpublished admin previews without genuine CONTROLLER JWT', async () => {
    const logger = createLogger('evaluation-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const mockScoring = {
      getAdminMeritPreview: vi.fn().mockResolvedValue({ previewOnly: true, published: false, items: [] }),
    };
    const app = buildEvaluationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      readinessChecks: [{ name: 'db', check: async () => true }],
      scoringService: mockScoring as never,
    });

    const forged = await request(app)
      .get('/api/v1/evaluation/admin/merit-preview?scope=GLOBAL')
      .set('x-admin-role', 'CONTROLLER');
    expect(forged.status).toBe(401);

    const candToken = signAuthToken(
      { sub: 'c1', email: 'c@t.test', role: 'CANDIDATE', fullName: 'C', candidateId: 'c1' },
      jwtSecret,
    );
    const wrongRole = await request(app)
      .get('/api/v1/evaluation/admin/merit-preview?scope=GLOBAL')
      .set('authorization', `Bearer ${candToken}`);
    expect(wrongRole.status).toBe(403);

    const ctrlToken = signAuthToken(
      { sub: 's1', email: 'ctrl@t.test', role: 'CONTROLLER', fullName: 'Ctrl' },
      jwtSecret,
    );
    const auth = await request(app)
      .get('/api/v1/evaluation/admin/merit-preview?scope=GLOBAL')
      .set('authorization', `Bearer ${ctrlToken}`);
    expect(auth.status).toBe(200);
    expect(auth.body.published).toBe(false);
    expect(auth.body.previewOnly).toBe(true);
  });
});
