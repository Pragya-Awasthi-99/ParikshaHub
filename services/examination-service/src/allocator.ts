import { createHash } from 'node:crypto';

export interface AllocatorApplicant {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  submittedAtMs: number;
}

export interface AllocatorShift {
  centreShiftId: string;
  centreCode: string;
  districtCode: string;
  shiftCode: string;
  totalSeats: number;
  groundFloorSeats: number;
  scribeSeats: number;
}

export interface AllocatedSeatRecord {
  applicationId: string;
  candidateId: string;
  centreShiftId: string;
  seatNumber: number;
  matchedPreference: 1 | 2 | 3;
  rollNumber: string;
}

export interface UnallocatedApplicantRecord {
  applicationId: string;
  reason: string;
}

export interface ShiftUsageSummary {
  centreShiftId: string;
  allocatedCount: number;
  allocatedGroundFloor: number;
  allocatedScribe: number;
}

export interface AllocationEngineResult {
  allocations: AllocatedSeatRecord[];
  unallocated: UnallocatedApplicantRecord[];
  shiftUsage: ShiftUsageSummary[];
  deterministicHash: string;
  durationMs: number;
}

interface ShiftState {
  centreShiftId: string;
  centreCode: string;
  shiftNum: string;
  totalSeats: number;
  groundFloorSeats: number;
  scribeSeats: number;
  allocatedCount: number;
  allocatedGroundFloor: number;
  allocatedScribe: number;
}

interface DistrictCursors {
  shifts: ShiftState[];
  generalStrict: number;
  generalAny: number;
  gfOnly: number;
  scribeOnly: number;
  gfAndScribe: number;
}

function shiftNumberFromCode(shiftCode: string): string {
  const digits = shiftCode.replace(/\D/g, '');
  return digits.length > 0 ? digits : '1';
}

function canAccept(shift: ShiftState, reqGf: boolean, reqScribe: boolean, strictNonAccessible: boolean): boolean {
  const remTotal = shift.totalSeats - shift.allocatedCount;
  if (remTotal <= 0) return false;

  const remGf = shift.groundFloorSeats - shift.allocatedGroundFloor;
  const remScribe = shift.scribeSeats - shift.allocatedScribe;

  if (reqGf && remGf <= 0) return false;
  if (reqScribe && remScribe <= 0) return false;

  if (strictNonAccessible) {
    // General candidate preserves ground-floor & scribe seats if upper/non-scribe capacity exists
    const nonGfRemaining = remTotal - remGf;
    const nonScribeRemaining = remTotal - remScribe;
    if (!reqGf && nonGfRemaining <= 0) return false;
    if (!reqScribe && nonScribeRemaining <= 0) return false;
  }

  return true;
}

function assignToShift(shift: ShiftState): { seatNumber: number } {
  shift.allocatedCount += 1;
  return { seatNumber: shift.allocatedCount };
}

function consumeCapacity(shift: ShiftState, reqGf: boolean, reqScribe: boolean): void {
  const remTotalBefore = shift.totalSeats - (shift.allocatedCount - 1);
  const remGf = shift.groundFloorSeats - shift.allocatedGroundFloor;
  const remScribe = shift.scribeSeats - shift.allocatedScribe;

  if (reqGf) {
    shift.allocatedGroundFloor += 1;
  } else if (remTotalBefore - 1 < remGf) {
    // Upper-floor capacity was exhausted, so general candidate occupied a ground-floor seat
    shift.allocatedGroundFloor += 1;
  }

  if (reqScribe) {
    shift.allocatedScribe += 1;
  } else if (remTotalBefore - 1 < remScribe) {
    // Non-scribe capacity was exhausted, so non-scribe candidate occupied a scribe-capable seat
    shift.allocatedScribe += 1;
  }
}

function pickShift(
  dc: DistrictCursors,
  reqGf: boolean,
  reqScribe: boolean,
): ShiftState | null {
  const len = dc.shifts.length;
  if (len === 0) return null;

  if (reqGf && reqScribe) {
    while (dc.gfAndScribe < len) {
      const s = dc.shifts[dc.gfAndScribe]!;
      if (canAccept(s, true, true, false)) return s;
      dc.gfAndScribe += 1;
    }
    return null;
  }

  if (reqGf) {
    while (dc.gfOnly < len) {
      const s = dc.shifts[dc.gfOnly]!;
      if (canAccept(s, true, false, false)) return s;
      dc.gfOnly += 1;
    }
    return null;
  }

  if (reqScribe) {
    while (dc.scribeOnly < len) {
      const s = dc.shifts[dc.scribeOnly]!;
      if (canAccept(s, false, true, false)) return s;
      dc.scribeOnly += 1;
    }
    return null;
  }

  // General candidate: first pass preserves ground-floor & scribe seats
  while (dc.generalStrict < len) {
    const s = dc.shifts[dc.generalStrict]!;
    if (canAccept(s, false, false, true)) return s;
    dc.generalStrict += 1;
  }

  // Fallback if all upper-floor/non-scribe seats in district are full
  while (dc.generalAny < len) {
    const s = dc.shifts[dc.generalAny]!;
    if (canAccept(s, false, false, false)) return s;
    dc.generalAny += 1;
  }

  return null;
}

function classifyUnallocatedReason(
  applicant: AllocatorApplicant,
  districts: Map<string, DistrictCursors>,
): string {
  const prefs = [applicant.districtPref1, applicant.districtPref2, applicant.districtPref3];
  const anyDistrictExists = prefs.some((d) => (districts.get(d)?.shifts.length ?? 0) > 0);
  if (!anyDistrictExists) {
    return 'NO_CENTRES_IN_PREFERRED_DISTRICTS';
  }
  if (applicant.requiresGroundFloor && applicant.requiresScribe) {
    return 'INSUFFICIENT_GROUND_FLOOR_AND_SCRIBE_SEATS';
  }
  if (applicant.requiresGroundFloor) {
    return 'INSUFFICIENT_GROUND_FLOOR_SEATS';
  }
  if (applicant.requiresScribe) {
    return 'INSUFFICIENT_SCRIBE_SEATS';
  }
  return 'INSUFFICIENT_SEAT_CAPACITY';
}

/**
 * Deterministic multi-round seat allocation engine.
 *
 * Complexity:
 * - Time: O(N log N + M log M) where N = applicants and M = centre-shifts.
 *   Monotonic per-district capability cursors make each shift scan amortized O(1).
 * - Space: O(N + M) for applicant ordering and flat allocation output arrays.
 *
 * Ordering & Fairness:
 * 1. Eligible applicants are sorted deterministically by (submittedAtMs ASC, applicationId ASC).
 * 2. Shifts per district are sorted deterministically by (centreCode ASC, shiftCode ASC).
 * 3. Allocation executes in 3 preference passes (Pass 1 = pref1, Pass 2 = pref2, Pass 3 = pref3).
 * 4. General candidates prefer non-accessible seats before falling back to ground-floor/scribe seats.
 */
export function allocateSeatsDeterministically(
  applicants: AllocatorApplicant[],
  shifts: AllocatorShift[],
): AllocationEngineResult {
  const startedAt = Date.now();

  const sortedApplicants = applicants.slice().sort((a, b) => {
    if (a.submittedAtMs !== b.submittedAtMs) {
      return a.submittedAtMs - b.submittedAtMs;
    }
    return a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0;
  });

  const sortedShifts = shifts.slice().sort((a, b) => {
    if (a.centreCode !== b.centreCode) {
      return a.centreCode < b.centreCode ? -1 : 1;
    }
    return a.shiftCode < b.shiftCode ? -1 : a.shiftCode > b.shiftCode ? 1 : 0;
  });

  const districtMap = new Map<string, DistrictCursors>();
  const allShiftStates: ShiftState[] = [];

  for (const s of sortedShifts) {
    if (s.totalSeats <= 0) continue;
    const state: ShiftState = {
      centreShiftId: s.centreShiftId,
      centreCode: s.centreCode,
      shiftNum: shiftNumberFromCode(s.shiftCode),
      totalSeats: s.totalSeats,
      groundFloorSeats: s.groundFloorSeats,
      scribeSeats: s.scribeSeats,
      allocatedCount: 0,
      allocatedGroundFloor: 0,
      allocatedScribe: 0,
    };
    allShiftStates.push(state);
    let dc = districtMap.get(s.districtCode);
    if (!dc) {
      dc = {
        shifts: [],
        generalStrict: 0,
        generalAny: 0,
        gfOnly: 0,
        scribeOnly: 0,
        gfAndScribe: 0,
      };
      districtMap.set(s.districtCode, dc);
    }
    dc.shifts.push(state);
  }

  const allocations: AllocatedSeatRecord[] = [];
  const remainingIndices: number[] = [];
  for (let i = 0; i < sortedApplicants.length; i += 1) {
    remainingIndices.push(i);
  }

  let currentPending = remainingIndices;
  for (const prefNum of [1, 2, 3] as const) {
    const nextPending: number[] = [];
    for (let k = 0; k < currentPending.length; k += 1) {
      const idx = currentPending[k]!;
      const applicant = sortedApplicants[idx]!;
      const districtCode =
        prefNum === 1
          ? applicant.districtPref1
          : prefNum === 2
            ? applicant.districtPref2
            : applicant.districtPref3;

      const dc = districtMap.get(districtCode);
      const chosen = dc
        ? pickShift(dc, applicant.requiresGroundFloor, applicant.requiresScribe)
        : null;

      if (!chosen) {
        nextPending.push(idx);
        continue;
      }

      const { seatNumber } = assignToShift(chosen);
      consumeCapacity(chosen, applicant.requiresGroundFloor, applicant.requiresScribe);

      const rollNumber = `PH26-${chosen.centreCode}-S${chosen.shiftNum}-${String(seatNumber).padStart(4, '0')}`;
      allocations.push({
        applicationId: applicant.applicationId,
        candidateId: applicant.candidateId,
        centreShiftId: chosen.centreShiftId,
        seatNumber,
        matchedPreference: prefNum,
        rollNumber,
      });
    }
    currentPending = nextPending;
    if (currentPending.length === 0) break;
  }

  const unallocated: UnallocatedApplicantRecord[] = [];
  for (let k = 0; k < currentPending.length; k += 1) {
    const applicant = sortedApplicants[currentPending[k]!]!;
    unallocated.push({
      applicationId: applicant.applicationId,
      reason: classifyUnallocatedReason(applicant, districtMap),
    });
  }

  const hash = createHash('sha256');
  for (let i = 0; i < allocations.length; i += 1) {
    const a = allocations[i]!;
    hash.update(`${a.applicationId}:${a.centreShiftId}:${a.seatNumber}\n`);
  }

  return {
    allocations,
    unallocated,
    shiftUsage: allShiftStates.map((s) => ({
      centreShiftId: s.centreShiftId,
      allocatedCount: s.allocatedCount,
      allocatedGroundFloor: s.allocatedGroundFloor,
      allocatedScribe: s.allocatedScribe,
    })),
    deterministicHash: hash.digest('hex'),
    durationMs: Date.now() - startedAt,
  };
}
