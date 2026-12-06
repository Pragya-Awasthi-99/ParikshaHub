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

  it('rejects resolving unpaid objections and emits OBJECTION_UPHELD only on UPHELD decision', async () => {
    const { ObjectionService } = await import('./objection-service');
    const objStore = new Map<string, Record<string, unknown>>();
    const outbox: Array<Record<string, unknown>> = [];

    const fakePrisma = {
      answerKeyObjection: {
        findUnique: async ({ where }: { where: { id: string } }) => objStore.get(where.id) ?? null,
        update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const updated = { ...objStore.get(where.id), ...data };
          objStore.set(where.id, updated);
          return updated;
        },
      },
      outboxEvent: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          outbox.push(data);
          return data;
        },
      },
      $transaction: async <T>(fn: (tx: typeof fakePrisma) => Promise<T>) => fn(fakePrisma),
    };

    const objIdUnpaid = 'aaaaaaaa-1111-4111-8111-111111111111';
    const objIdPaidUpheld = 'bbbbbbbb-1111-4111-8111-111111111111';
    const objIdPaidRejected = 'cccccccc-1111-4111-8111-111111111111';
    objStore.set(objIdUnpaid, {
      id: objIdUnpaid,
      candidateId: 'cand-1',
      answerKeyId: 'ak-1',
      scope: 'GLOBAL',
      shiftCode: 'SHIFT_1',
      questionNo: 3,
      proposedAnswer: 'B',
      status: 'PAYMENT_PENDING',
      paymentStatus: 'UNPAID',
    });
    objStore.set(objIdPaidUpheld, {
      id: objIdPaidUpheld,
      candidateId: 'cand-1',
      answerKeyId: 'ak-1',
      scope: 'GLOBAL',
      shiftCode: 'SHIFT_1',
      questionNo: 4,
      proposedAnswer: 'C',
      status: 'SUBMITTED',
      paymentStatus: 'PAID',
    });
    objStore.set(objIdPaidRejected, {
      id: objIdPaidRejected,
      candidateId: 'cand-2',
      answerKeyId: 'ak-1',
      scope: 'GLOBAL',
      shiftCode: 'SHIFT_1',
      questionNo: 5,
      proposedAnswer: 'D',
      status: 'SUBMITTED',
      paymentStatus: 'PAID',
    });

    const svc = new ObjectionService(
      fakePrisma as never,
      new InjectableClock('system'),
      createLogger('eval-obj-test', 'error'),
    );

    await expect(
      svc.resolveObjection({
        objectionId: objIdUnpaid,
        decision: 'UPHELD',
        resolutionNote: 'Should block',
        resolvedBy: 'eval@test',
        correlationId: 'c1',
      }),
    ).rejects.toThrow('cannot be resolved before');

    await svc.resolveObjection({
      objectionId: objIdPaidRejected,
      decision: 'REJECTED',
      resolutionNote: 'Original key matches textbook',
      resolvedBy: 'eval@test',
      correlationId: 'c2',
    });
    expect(outbox).toHaveLength(0);

    await svc.resolveObjection({
      objectionId: objIdPaidUpheld,
      decision: 'UPHELD',
      resolutionNote: 'Typo in provisional key Q4',
      resolvedBy: 'eval@test',
      correlationId: 'c3',
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.eventType).toBe('evaluation.objection.upheld');
  });

  it('allows internal normalisation export with test controls disabled and redacts PII/OMR on unauthenticated sheet status reads', async () => {
    const logger = createLogger('evaluation-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const internalToken = 'internal-service-secret-16chars';
    const fullSheet = {
      id: 'sheet-1',
      rollNumber: 'PH26-001',
      centreCode: 'C1',
      shiftCode: 'SHIFT_1',
      ingestionStatus: 'INGESTED',
      dlqRouted: false,
      failureReason: null,
      retryCount: 0,
      ingestedAt: '2026-12-06T10:00:00.000Z',
      candidateName: 'Secret Candidate',
      candidateDob: '1999-01-01',
      omrResponses: ['A', 'B'],
    };
    const app = buildEvaluationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      internalServiceToken: internalToken,
      readinessChecks: [{ name: 'db', check: async () => true }],
      ingestionService: {
        getSheetByRoll: async () => fullSheet,
      } as never,
      scoringService: {
        exportNormalisationRunForPublication: async (runId: string) => ({
          run: { id: runId, scope: 'GLOBAL' },
          items: [],
        }),
      } as never,
    });

    const unauthExport = await request(app).get('/internal/evaluation/normalisation-runs/run-1/export');
    expect(unauthExport.status).toBe(401);

    const okExport = await request(app)
      .get('/internal/evaluation/normalisation-runs/run-1/export')
      .set('x-internal-service-token', internalToken);
    expect(okExport.status).toBe(200);
    expect(okExport.body.run.id).toBe('run-1');

    const anonSheet = await request(app).get('/api/v1/evaluation/sheets/by-roll/PH26-001');
    expect(anonSheet.status).toBe(200);
    expect(anonSheet.body.ingestionStatus).toBe('INGESTED');
    expect(anonSheet.body.omrResponses).toBeUndefined();
    expect(anonSheet.body.candidateName).toBeUndefined();
    expect(anonSheet.body.candidateDob).toBeUndefined();

    const evalToken = signAuthToken(
      { sub: 'e1', email: 'eval@t.test', role: 'EVALUATOR', fullName: 'Eval' },
      jwtSecret,
    );
    const staffSheet = await request(app)
      .get('/api/v1/evaluation/sheets/by-roll/PH26-001')
      .set('authorization', `Bearer ${evalToken}`);
    expect(staffSheet.status).toBe(200);
    expect(staffSheet.body.omrResponses).toEqual(['A', 'B']);
  });

  it('derives authoritative exam scope for candidates, enforces ownership on objections (B08), and exposes only provisional key (B09)', async () => {
    const logger = createLogger('evaluation-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const candId = '22222222-2222-4222-8222-222222222222';
    const otherCandId = '33333333-3333-4333-8333-333333333333';
    const roll = 'PH26-D01-C1-S1-0001';

    const mockRollResolver = {
      resolveRolls: vi.fn(async (rolls: string[]) => {
        const m = new Map();
        if (rolls.includes(roll)) {
          m.set(roll, {
            rollNumber: roll,
            applicationId: '44444444-4444-4444-8444-444444444444',
            candidateId: candId,
            centreCode: 'D01-C1',
            shiftCode: 'SHIFT_1',
            status: 'ACTIVE',
          });
        }
        return m;
      }),
    };

    const submitObjectionSpy = vi.fn().mockResolvedValue({
      objection: { id: 'obj-1', scope: 'UAT-EXAM-01', shiftCode: 'SHIFT_1', questionNo: 1 },
      deduplicated: false,
    });

    const app = buildEvaluationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      rollResolver: mockRollResolver,
      scoringService: {
        getCandidateProvisionalKeyView: vi.fn().mockResolvedValue({
          provisionalKeyAvailable: true,
          objectionEligible: true,
          reason: 'Provisional answer key open.',
          rollNumber: roll,
          examScope: 'UAT-EXAM-01',
          shiftCode: 'SHIFT_1',
          answerKeyId: '55555555-5555-4555-8555-555555555555',
          keyVersion: 1,
          publishedAt: '2026-12-06T10:00:00.000Z',
          questions: [{ questionNo: 1, correctOptions: ['A'], isDropped: false }],
        }),
      } as never,
      objectionService: {
        submitObjection: submitObjectionSpy,
      } as never,
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const ownerToken = signAuthToken(
      { sub: 'u1', email: 'c@t.test', role: 'CANDIDATE', fullName: 'Owner', candidateId: candId },
      jwtSecret,
    );
    const otherToken = signAuthToken(
      { sub: 'u2', email: 'other@t.test', role: 'CANDIDATE', fullName: 'Other', candidateId: otherCandId },
      jwtSecret,
    );

    const otherProv = await request(app)
      .get(`/api/v1/evaluation/candidate/provisional-key?rollNumber=${roll}`)
      .set('authorization', `Bearer ${otherToken}`);
    expect(otherProv.status).toBe(403);

    const okProv = await request(app)
      .get(`/api/v1/evaluation/candidate/provisional-key?rollNumber=${roll}`)
      .set('authorization', `Bearer ${ownerToken}`);
    expect(okProv.status).toBe(200);
    expect(okProv.body.examScope).toBe('UAT-EXAM-01');
    expect(okProv.body.keyVersion).toBe(1);
    expect(okProv.body.questions).toHaveLength(1);

    // Reject manual scope tampering
    const forgedScope = await request(app)
      .post('/api/v1/evaluation/objections')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({
        scope: 'GLOBAL',
        rollNumber: roll,
        questionNo: 1,
        proposedAnswer: 'B',
        rationale: 'Trying to override derived scope',
      });
    expect(forgedScope.status).toBe(403);

    // Automatically derive scope when omitted
    const derivedOk = await request(app)
      .post('/api/v1/evaluation/objections')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({
        rollNumber: roll,
        questionNo: 1,
        proposedAnswer: 'B',
        rationale: 'Standard textbook derivation for Q1',
      });
    expect(derivedOk.status).toBe(201);
    expect(submitObjectionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'UAT-EXAM-01',
        shiftCode: 'SHIFT_1',
        answerKeyId: '55555555-5555-4555-8555-555555555555',
      }),
    );
  });
});
