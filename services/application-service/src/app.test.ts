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

  it('determines fee waiver eligibility by category or independent PwD status', () => {
    expect(isFeeWaiverEligible('PWD')).toBe(true);
    expect(isFeeWaiverEligible('SC')).toBe(true);
    expect(isFeeWaiverEligible('ST')).toBe(true);
    expect(isFeeWaiverEligible('GENERAL')).toBe(false);
    expect(isFeeWaiverEligible('OBC')).toBe(false);
    expect(isFeeWaiverEligible('EWS')).toBe(false);
    expect(isFeeWaiverEligible('GENERAL', true)).toBe(true);
    expect(isFeeWaiverEligible('OBC', true)).toBe(true);
  });

  it('rejects scribe accommodation requests without PwD declaration', async () => {
    const { ApplicationPaymentService } = await import('./payment-service');
    const svc = new ApplicationPaymentService(
      {} as never,
      {} as never,
      new InjectableClock('system'),
      createLogger('application-service-test', 'error'),
      'http://localhost:4001',
    );
    await expect(
      svc.registerCandidate({
        email: 'no-pwd@parikshahub.test',
        phone: '9999900001',
        fullName: 'Test Candidate',
        dob: '1999-01-01',
        category: 'GENERAL',
        isPwd: false,
        requiresScribe: true,
      }),
    ).rejects.toThrow('Scribe accommodation requires Person with Benchmark Disability (PwD) eligibility');
  });

  it('validates PNG and JPEG magic bytes for photo uploads', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const txt = Buffer.from('not-an-image');

    expect(detectImageMime(png)).toBe('image/png');
    expect(detectImageMime(jpg)).toBe('image/jpeg');
    expect(detectImageMime(txt)).toBeNull();
  });

  it('serves /api/v1/auth/demo-accounts only when test/demo controls are enabled', async () => {
    const logger = createLogger('application-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const disabledApp = buildApplicationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      readinessChecks: [{ name: 'db', check: async () => true }],
      authService: {} as never,
    });

    const disabledRes = await request(disabledApp).get('/api/v1/auth/demo-accounts');
    expect(disabledRes.status).toBe(404);

    const enabledApp = buildApplicationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: true, testControlToken: 'tok-123456' },
      jwtSecret,
      readinessChecks: [{ name: 'db', check: async () => true }],
      authService: {} as never,
    });
    const enabledRes = await request(enabledApp).get('/api/v1/auth/demo-accounts');
    expect(enabledRes.status).toBe(200);
    expect(Array.isArray(enabledRes.body.accounts)).toBe(true);
    expect(enabledRes.body.accounts.length).toBeGreaterThanOrEqual(4);
  });

  it('prevents duplicate ₹100 objection payments and issues exactly-once refunds under duplicate events', async () => {
    const { ApplicationPaymentService } = await import('./payment-service');
    const payments = new Map<string, Record<string, unknown>>();
    const refunds = new Map<string, Record<string, unknown>>();
    const processed = new Set<string>();
    const outbox: Array<Record<string, unknown>> = [];
    let gatewayCharges = 0;
    let gatewayRefunds = 0;

    const fakePrisma = {
      candidate: {
        findUnique: async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          application: { id: 'app-1' },
        }),
      },
      objectionPayment: {
        findFirst: async ({ where }: { where: { OR: Array<{ objectionId?: string; idempotencyKey?: string }> } }) => {
          for (const rec of payments.values()) {
            if (where.OR.some((c) => (c.objectionId && rec.objectionId === c.objectionId) || (c.idempotencyKey && rec.idempotencyKey === c.idempotencyKey))) {
              return rec;
            }
          }
          return null;
        },
        findUnique: async ({ where }: { where: { objectionId: string } }) =>
          payments.get(where.objectionId) ?? null,
        findUniqueOrThrow: async ({ where }: { where: { objectionId: string } }) => {
          const rec = payments.get(where.objectionId);
          if (!rec) throw new Error('missing');
          return rec;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          payments.set(data.objectionId as string, data);
          return data;
        },
        update: async ({ where, data }: { where: { objectionId: string }; data: Record<string, unknown> }) => {
          const rec = { ...payments.get(where.objectionId), ...data };
          payments.set(where.objectionId, rec);
          return rec;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: { objectionId: string; status: { notIn: string[] } };
          data: Record<string, unknown>;
        }) => {
          const cur = payments.get(where.objectionId);
          if (!cur || where.status.notIn.includes(String(cur.status))) {
            return { count: 0 };
          }
          payments.set(where.objectionId, { ...cur, ...data });
          return { count: 1 };
        },
      },
      objectionRefund: {
        findUnique: async ({ where }: { where: { objectionId: string } }) =>
          refunds.get(where.objectionId) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          refunds.set(data.objectionId as string, data);
          return data;
        },
      },
      processedEvent: {
        findUnique: async ({ where }: { where: { eventId_consumerName: { eventId: string; consumerName: string } } }) =>
          processed.has(`${where.eventId_consumerName.eventId}:${where.eventId_consumerName.consumerName}`)
            ? { eventId: where.eventId_consumerName.eventId }
            : null,
        createMany: async ({ data }: { data: Array<{ eventId: string; consumerName: string }> }) => {
          for (const row of data) processed.add(`${row.eventId}:${row.consumerName}`);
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

    const fakeGateway = {
      charge: async () => {
        gatewayCharges += 1;
        return { kind: 'OK' as const, gatewayTxnId: 'GW-OBJ-1', status: 'CAPTURED' as const };
      },
      queryStatus: async () => ({ found: true, status: 'CAPTURED' as const, gatewayTxnId: 'GW-OBJ-1' }),
      refund: async () => {
        gatewayRefunds += 1;
        return {
          gatewayRefundId: 'RFD-GW-1',
          status: 'REFUNDED' as const,
          refundedAt: new Date().toISOString(),
          idempotentReplay: false,
        };
      },
    };

    const svc = new ApplicationPaymentService(
      fakePrisma as never,
      fakeGateway as never,
      new InjectableClock('system'),
      createLogger('application-service-test', 'error'),
      'http://localhost:4001',
    );

    const objId = '11111111-1111-4111-8111-111111111111';
    const candId = '22222222-2222-4222-8222-222222222222';
    const pay1 = await svc.payObjectionFee({
      objectionId: objId,
      candidateId: candId,
      idempotencyKey: 'idem-1',
      correlationId: 'corr-1',
    });
    const pay2 = await svc.payObjectionFee({
      objectionId: objId,
      candidateId: candId,
      idempotencyKey: 'idem-1',
      correlationId: 'corr-1',
    });
    expect(pay1.deduplicated).toBe(false);
    expect(pay2.deduplicated).toBe(true);
    expect(gatewayCharges).toBe(1);

    const upheldPayload = {
      objectionId: objId,
      candidateId: candId,
      answerKeyId: '33333333-3333-4333-8333-333333333333',
      scope: 'GLOBAL',
      shiftCode: 'SHIFT_1',
      questionNo: 5,
      proposedAnswer: 'B',
      resolvedBy: 'evaluator@parikshahub.test',
      resolvedAt: new Date().toISOString(),
    };
    const r1 = await svc.processObjectionUpheldRefund({
      eventId: '44444444-4444-4444-8444-444444444444',
      correlationId: 'corr-2',
      payload: upheldPayload,
    });
    const r2 = await svc.processObjectionUpheldRefund({
      eventId: '55555555-5555-4555-8555-555555555555',
      correlationId: 'corr-2',
      payload: upheldPayload,
    });
    expect(r1.outcome).toBe('REFUNDED');
    expect(r2.outcome).toBe('ALREADY_REFUNDED');
    expect(gatewayRefunds).toBe(1);
    expect(outbox.filter((e) => e.eventType === 'application.objection.refunded')).toHaveLength(1);
  });

  it('protects candidate profile PII (Invariant 10) and allows internal contacts with test controls disabled', async () => {
    const logger = createLogger('application-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const internalToken = 'internal-service-secret-16chars';
    const app = buildApplicationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      internalServiceToken: internalToken,
      readinessChecks: [{ name: 'db', check: async () => true }],
      paymentService: {
        getCandidate: async (id: string) => ({ id, email: 'owner@t.test', fullName: 'Owner' }),
        getCandidateContacts: async (ids: string[]) =>
          ids.map((id) => ({ id, phone: '9800000111' })),
      } as never,
    });

    const anonProfile = await request(app).get('/api/v1/candidates/cand-1');
    expect(anonProfile.status).toBe(401);

    const otherToken = signAuthToken(
      { sub: 'u2', email: 'other@t.test', role: 'CANDIDATE', fullName: 'Other', candidateId: 'cand-2' },
      jwtSecret,
    );
    const crossProfile = await request(app)
      .get('/api/v1/candidates/cand-1')
      .set('authorization', `Bearer ${otherToken}`);
    expect(crossProfile.status).toBe(403);

    const ownerToken = signAuthToken(
      { sub: 'u1', email: 'owner@t.test', role: 'CANDIDATE', fullName: 'Owner', candidateId: 'cand-1' },
      jwtSecret,
    );
    const ownProfile = await request(app)
      .get('/api/v1/candidates/cand-1')
      .set('authorization', `Bearer ${ownerToken}`);
    expect(ownProfile.status).toBe(200);
    expect(ownProfile.body.email).toBe('owner@t.test');

    const unauthContacts = await request(app)
      .post('/internal/applications/contacts')
      .send({ candidateIds: ['11111111-1111-4111-8111-111111111111'] });
    expect(unauthContacts.status).toBe(401);

    const okContacts = await request(app)
      .post('/internal/applications/contacts')
      .set('x-internal-service-token', internalToken)
      .send({ candidateIds: ['11111111-1111-4111-8111-111111111111'] });
    expect(okContacts.status).toBe(200);
    expect(okContacts.body.count).toBe(1);
  });

  it('persists pre-submission candidate profile updates and application draft securely per owner', async () => {
    const logger = createLogger('application-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    let savedDraft: { step: number; districtPref1?: string } | null = null;
    let submitted = false;

    const app = buildApplicationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      readinessChecks: [{ name: 'db', check: async () => true }],
      paymentService: {
        updateCandidateProfile: async (id: string, input: { category?: string }) => {
          if (submitted) {
            const { DomainError } = await import('./payment-service');
            throw new DomainError(409, 'Already submitted');
          }
          return { id, category: input.category ?? 'GENERAL' };
        },
        getApplicationDraft: async () => savedDraft,
        saveApplicationDraft: async (_id: string, d: { step: number; districtPref1?: string }) => {
          savedDraft = d;
          return savedDraft;
        },
      } as never,
    });

    const ownerToken = signAuthToken(
      { sub: 'u1', email: 'owner@t.test', role: 'CANDIDATE', fullName: 'Owner', candidateId: 'cand-1' },
      jwtSecret,
    );
    const otherToken = signAuthToken(
      { sub: 'u2', email: 'other@t.test', role: 'CANDIDATE', fullName: 'Other', candidateId: 'cand-2' },
      jwtSecret,
    );

    const crossPatch = await request(app)
      .patch('/api/v1/candidates/cand-1')
      .set('authorization', `Bearer ${otherToken}`)
      .send({ category: 'SC' });
    expect(crossPatch.status).toBe(403);

    const ownPatch = await request(app)
      .patch('/api/v1/candidates/cand-1')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({ category: 'SC', isPwd: true, requiresGroundFloor: true });
    expect(ownPatch.status).toBe(200);
    expect(ownPatch.body.category).toBe('SC');

    const putDraft = await request(app)
      .put('/api/v1/candidates/cand-1/draft')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({ step: 4, districtPref1: 'D02' });
    expect(putDraft.status).toBe(200);
    expect(putDraft.body.draft.step).toBe(4);

    const getDraft = await request(app)
      .get('/api/v1/candidates/cand-1/draft')
      .set('authorization', `Bearer ${ownerToken}`);
    expect(getDraft.status).toBe(200);
    expect(getDraft.body.draft).toEqual({ step: 4, districtPref1: 'D02' });

    submitted = true;
    const lockedPatch = await request(app)
      .patch('/api/v1/candidates/cand-1')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({ category: 'GENERAL' });
    expect(lockedPatch.status).toBe(409);
  });
});
