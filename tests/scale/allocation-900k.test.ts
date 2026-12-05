import { describe, expect, it } from 'vitest';
import {
  allocateSeatsDeterministically,
  type AllocatorApplicant,
  type AllocatorShift,
} from '../../services/examination-service/src/allocator';

const SCALE_APPLICANTS = Number(process.env.ALLOCATION_SCALE_COUNT ?? 900_000);
const NUM_DISTRICTS = 30;
const NUM_CENTRES = 450; // 15 centres per district
const SHIFTS_PER_CENTRE = 3; // 1,350 centre-shifts

function hexUuidFromInt(prefix: number, n: number): string {
  const hi = prefix.toString(16).padStart(8, '0');
  const lo = n.toString(16).padStart(12, '0');
  return `${hi}-0000-4000-8000-${lo}`;
}

describe('Scenario 2 scale verification (900,000 applicants across 450 centres, 30 districts, 3 shifts)', () => {
  it('allocates deterministically with zero overfills and full accessibility compliance', { timeout: 60_000 }, () => {
    const districts = Array.from({ length: NUM_DISTRICTS }, (_, i) =>
      `D${String(i + 1).padStart(2, '0')}`,
    );

    // 450 centres with 600..1,200 seats per shift (within assessment 200..1,200 bounds),
    // ensuring > 1.2M total capacity across 3 shifts so 900k applicants fit cleanly.
    const shifts: AllocatorShift[] = [];
    for (let c = 0; c < NUM_CENTRES; c += 1) {
      const districtCode = districts[c % NUM_DISTRICTS]!;
      const centreCode = `${districtCode}-C${String(Math.floor(c / NUM_DISTRICTS) + 1).padStart(2, '0')}`;
      const seatsPerShift = 600 + ((c * 37) % 601); // 600..1,200 within 200..1,200
      const gfSeats = Math.floor(seatsPerShift * 0.15);
      const scribeSeats = Math.floor(seatsPerShift * 0.05);

      for (let s = 1; s <= SHIFTS_PER_CENTRE; s += 1) {
        shifts.push({
          centreShiftId: hexUuidFromInt(1000, c * SHIFTS_PER_CENTRE + s),
          centreCode,
          districtCode,
          shiftCode: `SHIFT_${s}`,
          totalSeats: seatsPerShift,
          groundFloorSeats: gfSeats,
          scribeSeats,
        });
      }
    }

    const baseTime = Date.UTC(2026, 10, 1, 9, 0, 0);
    const applicants: AllocatorApplicant[] = new Array(SCALE_APPLICANTS);
    for (let i = 0; i < SCALE_APPLICANTS; i += 1) {
      const d1 = i % NUM_DISTRICTS;
      const d2 = (i + 7) % NUM_DISTRICTS;
      const d3 = (i + 13) % NUM_DISTRICTS;
      applicants[i] = {
        applicationId: hexUuidFromInt(2000, i),
        applicationNumber: `PH26-${i}`,
        candidateId: hexUuidFromInt(3000, i),
        districtPref1: districts[d1]!,
        districtPref2: districts[d2]!,
        districtPref3: districts[d3]!,
        requiresGroundFloor: i % 33 === 0, // ~3%
        requiresScribe: i % 100 === 0, // 1%
        submittedAtMs: baseTime + i * 10,
      };
    }

    const t1 = Date.now();
    const run1 = allocateSeatsDeterministically(applicants, shifts);
    const elapsed1 = Date.now() - t1;

    // Repeat run with reversed inputs to prove determinism regardless of input scan order
    const t2 = Date.now();
    const run2 = allocateSeatsDeterministically(
      applicants.slice().reverse(),
      shifts.slice().reverse(),
    );
    const elapsed2 = Date.now() - t2;

    const shiftLookup = new Map(shifts.map((s) => [s.centreShiftId, s]));
    for (const usage of run1.shiftUsage) {
      const cap = shiftLookup.get(usage.centreShiftId)!;
      expect(usage.allocatedCount).toBeLessThanOrEqual(cap.totalSeats);
      expect(usage.allocatedGroundFloor).toBeLessThanOrEqual(cap.groundFloorSeats);
      expect(usage.allocatedScribe).toBeLessThanOrEqual(cap.scribeSeats);
    }

    expect(run1.allocations).toHaveLength(SCALE_APPLICANTS);
    expect(run1.unallocated).toHaveLength(0);
    expect(run1.deterministicHash).toBe(run2.deterministicHash);

    const memMb = Math.round(process.memoryUsage().heapUsed / (1024 * 1024));
    console.info(
      JSON.stringify({
        scaleTest: 'Scenario2-Allocation',
        applicants: SCALE_APPLICANTS,
        centres: NUM_CENTRES,
        shifts: shifts.length,
        run1Ms: elapsed1,
        run2Ms: elapsed2,
        heapUsedMb: memMb,
        deterministicHash: run1.deterministicHash,
      }),
    );
  });
});
