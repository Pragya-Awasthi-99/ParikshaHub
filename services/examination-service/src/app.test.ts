import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, InjectableClock } from '@parikshahub/shared';
import { allocateSeatsDeterministically, type AllocatorApplicant, type AllocatorShift } from './allocator';
import { buildExaminationApp } from './app';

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
    expect(info.body.status).toBe('scenario-2-ready');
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
});
