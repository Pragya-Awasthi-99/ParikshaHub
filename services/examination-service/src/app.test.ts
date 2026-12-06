import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createLogger, InjectableClock, signAuthToken } from '@parikshahub/shared';
import { allocateSeatsDeterministically, type AllocatorApplicant, type AllocatorShift } from './allocator';
import { generateAdmitCardPdf } from './admit-card-pdf';
import { buildExaminationApp } from './app';
import type { AdmitCardService } from './admit-card-service';
import type { ExaminationAllocationService } from './allocation-service';

describe('examination-service foundation and deterministic allocator', () => {
  it('serves /health and service info', async () => {
    const logger = createLogger('examination-service-test', 'error');
    const app = buildExaminationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.service).toBe('examination-service');

    const info = await request(app).get('/api/v1/examination/info');
    expect(info.status).toBe(200);
    expect(info.body.status).toBe('scenario-4-ready');
  });

  it('generates a valid PDF binary with QR code and candidate details', async () => {
    // Minimal 1x1 transparent PNG
    const samplePng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const out = await generateAdmitCardPdf({
      rollNumber: 'PH26-D01-C1-S1-0001',
      applicationNumber: 'PH2026-TEST01',
      fullName: 'Priya Test Candidate',
      dob: '1998-05-14',
      requiresGroundFloor: true,
      requiresScribe: false,
      centreCode: 'D01-C1',
      centreName: 'Test Centre',
      districtCode: 'D01',
      shiftCode: 'SHIFT_1',
      startsAtIso: '2026-12-20T09:00:00.000Z',
      seatNumber: 1,
      cardVersion: 1,
      qrVerifyUrl: 'http://localhost:8080/api/v1/examination/admit-cards/verify/tok-1',
      photoBuffer: samplePng,
    });

    expect(out.pdfBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(out.pdfBuffer.length).toBeGreaterThan(1000);
    expect(out.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('allocates deterministically by district preference, timestamp, and accessibility with zero overfill', () => {
    const shifts: AllocatorShift[] = [
      {
        centreShiftId: 'shift-1',
        centreCode: 'D01-C01',
        districtCode: 'D01',
        shiftCode: 'SHIFT_1',
        totalSeats: 2,
        groundFloorSeats: 1,
        scribeSeats: 1,
      },
      {
        centreShiftId: 'shift-2',
        centreCode: 'D02-C01',
        districtCode: 'D02',
        shiftCode: 'SHIFT_1',
        totalSeats: 1,
        groundFloorSeats: 0,
        scribeSeats: 0,
      },
    ];

    const applicants: AllocatorApplicant[] = [
      // General applicant applied earlier, wants D01 -> takes upper-floor seat (preserving 1 GF seat!)
      {
        applicationId: '00000000-0000-0000-0000-000000000001',
        applicationNumber: 'APP-1',
        candidateId: 'c1',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        requiresGroundFloor: false,
        requiresScribe: false,
        submittedAtMs: 1000,
      },
      // PwD + Scribe applied slightly later, wants D01 -> gets preserved GF+Scribe seat in shift-1
      {
        applicationId: '00000000-0000-0000-0000-000000000002',
        applicationNumber: 'APP-2',
        candidateId: 'c2',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        requiresGroundFloor: true,
        requiresScribe: true,
        submittedAtMs: 2000,
      },
      // 3rd applicant wants D01 (now full) -> falls back to pref2 D02 (shift-2)
      {
        applicationId: '00000000-0000-0000-0000-000000000003',
        applicationNumber: 'APP-3',
        candidateId: 'c3',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        requiresGroundFloor: false,
        requiresScribe: false,
        submittedAtMs: 3000,
      },
      // 4th applicant needs ground floor in D01/D02/D03 -> no compatible seats remain -> UNALLOCATED
      {
        applicationId: '00000000-0000-0000-0000-000000000004',
        applicationNumber: 'APP-4',
        candidateId: 'c4',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        requiresGroundFloor: true,
        requiresScribe: false,
        submittedAtMs: 4000,
      },
    ];

    const run1 = allocateSeatsDeterministically(applicants, shifts);
    const run2 = allocateSeatsDeterministically(applicants.slice().reverse(), shifts.slice().reverse());

    expect(run1.deterministicHash).toBe(run2.deterministicHash);
    expect(run1.allocations).toHaveLength(3);
    expect(run1.unallocated).toEqual([
      {
        applicationId: '00000000-0000-0000-0000-000000000004',
        reason: 'INSUFFICIENT_GROUND_FLOOR_SEATS',
      },
    ]);

    const app2Seat = run1.allocations.find((a) => a.applicationId.endsWith('0002'));
    expect(app2Seat?.centreShiftId).toBe('shift-1');
    expect(app2Seat?.matchedPreference).toBe(1);

    const app3Seat = run1.allocations.find((a) => a.applicationId.endsWith('0003'));
    expect(app3Seat?.centreShiftId).toBe('shift-2');
    expect(app3Seat?.matchedPreference).toBe(2);
  });

  it('breaks identical timestamps deterministically by applicationId', () => {
    const shifts: AllocatorShift[] = [
      {
        centreShiftId: 'shift-a',
        centreCode: 'D01-C01',
        districtCode: 'D01',
        shiftCode: 'SHIFT_1',
        totalSeats: 1,
        groundFloorSeats: 0,
        scribeSeats: 0,
      },
    ];
    const applicants: AllocatorApplicant[] = [
      {
        applicationId: 'bbbbbbbb-0000-0000-0000-000000000001',
        applicationNumber: 'APP-B',
        candidateId: 'cb',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        requiresGroundFloor: false,
        requiresScribe: false,
        submittedAtMs: 5000,
      },
      {
        applicationId: 'aaaaaaaa-0000-0000-0000-000000000001',
        applicationNumber: 'APP-A',
        candidateId: 'ca',
        districtPref1: 'D01',
        districtPref2: 'D02',
        districtPref3: 'D03',
        requiresGroundFloor: false,
        requiresScribe: false,
        submittedAtMs: 5000,
      },
    ];

    const res = allocateSeatsDeterministically(applicants, shifts);
    expect(res.allocations).toHaveLength(1);
    expect(res.allocations[0]?.applicationId).toBe('aaaaaaaa-0000-0000-0000-000000000001');
  });

  it('enforces CONTROLLER JWT on centre cancellation and candidate ownership on priority regeneration', async () => {
    const logger = createLogger('examination-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const mockAlloc = {
      cancelCentreAndReallocate: vi.fn().mockResolvedValue({ reallocatedCount: 5 }),
    } as unknown as ExaminationAllocationService;
    const mockCards = {
      getCandidateCardStatus: vi.fn().mockResolvedValue({ candidateId: 'cand-owner' }),
      triggerPriorityRegenerationForApplication: vi.fn().mockResolvedValue({ id: 'card-v2', cardVersion: 2 }),
    } as unknown as AdmitCardService;

    const app = buildExaminationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      allocationService: mockAlloc,
      admitCardService: mockCards,
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const candToken = signAuthToken(
      { sub: 'u1', email: 'c@t.test', role: 'CANDIDATE', fullName: 'C1', candidateId: 'cand-other' },
      jwtSecret,
    );
    const ctrlToken = signAuthToken(
      { sub: 'u2', email: 'ctrl@t.test', role: 'CONTROLLER', fullName: 'Ctrl' },
      jwtSecret,
    );

    const cancelCand = await request(app)
      .post('/api/v1/examination/centres/C01/cancel')
      .set('authorization', `Bearer ${candToken}`)
      .send({ reason: 'Flooded' });
    expect(cancelCand.status).toBe(403);

    const cancelCtrl = await request(app)
      .post('/api/v1/examination/centres/C01/cancel')
      .set('authorization', `Bearer ${ctrlToken}`)
      .send({ reason: 'Flooded' });
    expect(cancelCtrl.status).toBe(200);

    const regenOther = await request(app)
      .post('/api/v1/examination/admit-cards/regenerate/00000000-0000-0000-0000-000000000099')
      .set('authorization', `Bearer ${candToken}`)
      .send({});
    expect(regenOther.status).toBe(403);

    const ownerToken = signAuthToken(
      { sub: 'u3', email: 'owner@t.test', role: 'CANDIDATE', fullName: 'Owner', candidateId: 'cand-owner' },
      jwtSecret,
    );
    const regenOwner = await request(app)
      .post('/api/v1/examination/admit-cards/regenerate/00000000-0000-0000-0000-000000000099')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({});
    expect(regenOwner.status).toBe(202);
  });

  it('supports targeted admit card generation without global bulk (B05) and preserves historical QR metadata (B07)', async () => {
    const logger = createLogger('examination-service-test', 'error');
    const jwtSecret = 'test-jwt-secret-123456';
    const targetAppId = '11111111-1111-4111-8111-111111111111';
    const mockCards = {
      generateTargetedCards: vi.fn().mockResolvedValue({
        batchRun: { id: 'batch-targeted', batchType: 'TARGETED', status: 'PROCESSING', totalCards: 1 },
        targetedCount: 1,
        queuedCount: 1,
        skippedAlreadyIssuedCount: 0,
        unallocatedApplicationIds: [],
        message: 'Queued 1 targeted admit card(s) without triggering global bulk generation.',
      }),
      verifyQrToken: vi.fn().mockResolvedValue({
        valid: false,
        status: 'REPLACED',
        cardVersion: 1,
        rollNumber: 'PH26-UAT-C01-S1-0001',
        centreCode: 'UAT-C01',
        shiftCode: 'SHIFT_1',
        verifiedAt: new Date().toISOString(),
      }),
    } as unknown as AdmitCardService;

    const app = buildExaminationApp({
      logger,
      clock: new InjectableClock('system'),
      testControls: { enableTestControls: false },
      jwtSecret,
      admitCardService: mockCards,
      readinessChecks: [{ name: 'db', check: async () => true }],
    });

    const candToken = signAuthToken(
      { sub: 'u1', email: 'c@t.test', role: 'CANDIDATE', fullName: 'C1', candidateId: 'cand-1' },
      jwtSecret,
    );
    const ctrlToken = signAuthToken(
      { sub: 'u2', email: 'ctrl@t.test', role: 'CONTROLLER', fullName: 'Ctrl' },
      jwtSecret,
    );

    const forbidden = await request(app)
      .post('/api/v1/examination/admit-cards/generate-targeted')
      .set('authorization', `Bearer ${candToken}`)
      .send({ applicationIds: [targetAppId] });
    expect(forbidden.status).toBe(403);

    const targetedRes = await request(app)
      .post('/api/v1/examination/admit-cards/generate-targeted')
      .set('authorization', `Bearer ${ctrlToken}`)
      .send({ applicationIds: [targetAppId] });
    expect(targetedRes.status).toBe(202);
    expect(targetedRes.body.queuedCount).toBe(1);

    const qrRes = await request(app).get('/api/v1/examination/admit-cards/verify/tok-v1');
    expect(qrRes.status).toBe(404);
    expect(qrRes.body.valid).toBe(false);
    expect(qrRes.body.status).toBe('REPLACED');
    expect(qrRes.body.rollNumber).toBe('PH26-UAT-C01-S1-0001');
    expect(qrRes.body.centreCode).toBe('UAT-C01');
    expect(qrRes.body.shiftCode).toBe('SHIFT_1');
  });

  it('returns historical snapshot centreCode/shiftCode when AdmitCardService.verifyQrToken checks replaced v1 card', async () => {
    const { AdmitCardService } = await import('./admit-card-service');
    const fakePrisma = {
      admitCard: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'card-v1',
          applicationId: 'app-1',
          rollNumber: 'PH26-UAT-C01-S1-0001',
          centreCode: 'UAT-C01',
          shiftCode: 'SHIFT_1',
          cardVersion: 1,
          status: 'REPLACED',
        }),
      },
      seatAllocation: {
        findUnique: vi.fn().mockResolvedValue({
          applicationId: 'app-1',
          rollNumber: 'PH26-UAT-C02-S1-0002',
          status: 'ACTIVE',
          centreShift: {
            shiftCode: 'SHIFT_1',
            centre: { code: 'UAT-C02' },
          },
        }),
      },
    };
    const svc = new AdmitCardService(
      fakePrisma as never,
      new InjectableClock('system'),
      createLogger('admit-qr-test', 'error'),
      {} as never,
      'http://localhost:8080',
    );
    const verified = await svc.verifyQrToken('tok-v1');
    expect(verified.valid).toBe(false);
    expect(verified.status).toBe('REPLACED');
    expect(verified.rollNumber).toBe('PH26-UAT-C01-S1-0001');
    expect(verified.centreCode).toBe('UAT-C01');
    expect(verified.shiftCode).toBe('SHIFT_1');
  });
});
