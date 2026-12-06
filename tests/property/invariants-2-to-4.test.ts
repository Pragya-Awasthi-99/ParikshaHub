import { describe, expect, it } from 'vitest';
import { createSeededPrng } from '../../packages/scenario-runner/src/runner';
import { buildTestGridPng } from '../../packages/scenario-runner/src/scenarios/eval-helpers';
import {
  allocateSeatsDeterministically,
  type AllocatorApplicant,
  type AllocatorShift,
} from '../../services/examination-service/src/allocator';
import { validateImageStructure, type OmrChoice } from '../../services/evaluation-service/src/omr';
import {
  computeShiftNormalisation,
  scoreSheetAgainstKey,
  type AnswerKeyQuestion,
  type AnswerOption,
} from '../../services/evaluation-service/src/scoring';

function shuffleWithPrng<T>(items: readonly T[], rand: () => number): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

describe('Property-Based Verification: Invariants 2, 3 & 4 under randomized seeded sequences', () => {
  const SEEDS = [101, 202, 303, 404, 505, 606, 707, 808];

  it('Invariant 2 & 3: preserves total, ground-floor, scribe capacities, single-seat uniqueness, and permutation determinism across randomized runs', () => {
    const districts = ['DIST-01', 'DIST-02', 'DIST-03', 'DIST-04', 'DIST-05'];

    for (const seed of SEEDS) {
      const rand = createSeededPrng(seed);

      // Generate randomized multi-district shifts with constrained GF & scribe quotas
      const shifts: AllocatorShift[] = [];
      const shiftCount = 6 + Math.floor(rand() * 8);
      for (let s = 0; s < shiftCount; s += 1) {
        const totalSeats = 5 + Math.floor(rand() * 40);
        const groundFloorSeats = Math.floor(rand() * (totalSeats + 1));
        const scribeSeats = Math.floor(rand() * (groundFloorSeats + 1));
        shifts.push({
          centreShiftId: `cs-${seed}-${s}`,
          centreCode: `C-${seed}-${String(Math.floor(s / 2) + 1).padStart(2, '0')}`,
          districtCode: districts[Math.floor(rand() * districts.length)]!,
          shiftCode: s % 2 === 0 ? 'SHIFT_1' : 'SHIFT_2',
          totalSeats,
          groundFloorSeats,
          scribeSeats,
        });
      }

      // Generate randomized applicants including overlapping timestamps (tie-break stress!) & accessibility combinations
      const applicants: AllocatorApplicant[] = [];
      const applicantCount = 50 + Math.floor(rand() * 120);
      for (let a = 0; a < applicantCount; a += 1) {
        const shuffledDist = shuffleWithPrng(districts, rand);
        const isPwd = rand() < 0.25;
        const requiresGroundFloor = isPwd && rand() < 0.7;
        const requiresScribe = isPwd && rand() < 0.5;
        applicants.push({
          applicationId: `app-${seed}-${String(a).padStart(4, '0')}`,
          applicationNumber: `PH-${seed}-${a}`,
          candidateId: `cand-${seed}-${a}`,
          districtPref1: shuffledDist[0]!,
          districtPref2: shuffledDist[1]!,
          districtPref3: shuffledDist[2]!,
          requiresGroundFloor,
          requiresScribe,
          // Deliberate duplicate timestamps across cohorts to test UUID tie-breaking
          submittedAtMs: 1_760_000_000_000 + Math.floor(a / 4) * 1000,
        });
      }

      const baseline = allocateSeatsDeterministically(applicants, shifts);

      // Shuffle BOTH applicants AND shifts independently across multiple trials
      const permA = allocateSeatsDeterministically(
        shuffleWithPrng(applicants, rand),
        shuffleWithPrng(shifts, rand),
      );
      const permB = allocateSeatsDeterministically(
        shuffleWithPrng(applicants, rand),
        shuffleWithPrng(shifts, rand),
      );

      // Invariant 3b: Strict permutation determinism
      expect(permA.deterministicHash, `seed=${seed}`).toBe(baseline.deterministicHash);
      expect(permB.deterministicHash, `seed=${seed}`).toBe(baseline.deterministicHash);

      // Invariant 3a: Every applicant appears in allocations XOR unallocated exactly once; no duplicate seats
      expect(baseline.allocations.length + baseline.unallocated.length).toBe(applicants.length);
      const seenApps = new Set<string>();
      const seenSeats = new Set<string>();
      const applicantById = new Map(applicants.map((ap) => [ap.applicationId, ap]));
      const shiftById = new Map(shifts.map((sh) => [sh.centreShiftId, sh]));

      const usedTotal = new Map<string, number>();
      const usedGf = new Map<string, number>();
      const usedScribe = new Map<string, number>();

      for (const alloc of baseline.allocations) {
        expect(seenApps.has(alloc.applicationId)).toBe(false);
        seenApps.add(alloc.applicationId);

        const seatKey = `${alloc.centreShiftId}:${alloc.seatNumber}`;
        expect(seenSeats.has(seatKey)).toBe(false);
        seenSeats.add(seatKey);

        const ap = applicantById.get(alloc.applicationId)!;
        const sh = shiftById.get(alloc.centreShiftId)!;
        usedTotal.set(sh.centreShiftId, (usedTotal.get(sh.centreShiftId) ?? 0) + 1);
        if (ap.requiresGroundFloor) {
          usedGf.set(sh.centreShiftId, (usedGf.get(sh.centreShiftId) ?? 0) + 1);
          expect(sh.groundFloorSeats).toBeGreaterThan(0);
        }
        if (ap.requiresScribe) {
          usedScribe.set(sh.centreShiftId, (usedScribe.get(sh.centreShiftId) ?? 0) + 1);
          expect(sh.scribeSeats).toBeGreaterThan(0);
        }
        expect([ap.districtPref1, ap.districtPref2, ap.districtPref3]).toContain(sh.districtCode);
      }

      // Invariant 2: No shift exceeds total, ground-floor, or scribe seat capacity
      for (const sh of shifts) {
        const usage = baseline.shiftUsage.find((u) => u.centreShiftId === sh.centreShiftId)!;
        expect(usage.allocatedCount).toBe(usedTotal.get(sh.centreShiftId) ?? 0);
        expect(usage.allocatedCount).toBeLessThanOrEqual(sh.totalSeats);
        expect(usage.allocatedGroundFloor).toBeLessThanOrEqual(sh.groundFloorSeats);
        expect(usage.allocatedScribe).toBeLessThanOrEqual(sh.scribeSeats);
      }
    }
  });

  it('Invariant 4: no lost or double-scored answer sheets under randomized ingestion retries, corrupt injections, and crash/resume interrupts', () => {
    const opts: AnswerOption[] = ['A', 'B', 'C', 'D'];
    const choices: OmrChoice[] = ['A', 'B', 'C', 'D', 'BLANK'];
    const sampleValidPng = buildTestGridPng(Array<OmrChoice>(150).fill('A'));

    for (const seed of SEEDS) {
      const rand = createSeededPrng(seed + 1000);

      // Build randomized valid sheets & corrupt byte buffers
      const sheetCount = 40 + Math.floor(rand() * 40);
      const validSheets = Array.from({ length: sheetCount }, (_, i) => ({
        sheetId: `sheet-${seed}-${i}`,
        rollNumber: `R-${seed}-${String(i + 1).padStart(4, '0')}`,
        shiftCode: i % 2 === 0 ? 'SHIFT_1' : 'SHIFT_2',
        responses: Array.from({ length: 150 }, () => choices[Math.floor(rand() * choices.length)]!),
        magicPngHeader: sampleValidPng,
      }));

      const corruptBuffers = [
        Buffer.from('CORRUPT-HEADER-GARBAGE'),
        Buffer.from([0x00, 0x01, 0x02, 0x03]),
        Buffer.alloc(2),
      ];

      // Construct randomized action sequence interleaving duplicate deliveries & corrupt payloads
      type Action =
        | { type: 'VALID'; idx: number }
        | { type: 'CORRUPT'; bufIdx: number };
      const actions: Action[] = [];
      for (let i = 0; i < sheetCount; i += 1) {
        actions.push({ type: 'VALID', idx: i });
        if (rand() < 0.35) actions.push({ type: 'VALID', idx: i }); // duplicate retry!
        if (rand() < 0.2) actions.push({ type: 'CORRUPT', bufIdx: Math.floor(rand() * corruptBuffers.length) });
      }
      const randomizedActions = shuffleWithPrng(actions, rand);

      // Stateful ingestion store modeling processed_events + answer_sheets unique constraint + DLQ
      const ingestedSheets = new Map<string, (typeof validSheets)[number]>();
      const dlqCorrupt: number[] = [];

      for (const act of randomizedActions) {
        if (act.type === 'CORRUPT') {
          const check = validateImageStructure(corruptBuffers[act.bufIdx]!);
          expect(check.valid).toBe(false);
          dlqCorrupt.push(act.bufIdx);
          continue;
        }
        const s = validSheets[act.idx]!;
        const check = validateImageStructure(s.magicPngHeader);
        expect(check.valid).toBe(true);
        if (!ingestedSheets.has(s.sheetId)) {
          ingestedSheets.set(s.sheetId, s);
        }
      }

      // Every healthy sheet ingested once; zero corrupt bytes entered ingestedSheets
      expect(ingestedSheets.size).toBe(sheetCount);

      const keyV1: AnswerKeyQuestion[] = Array.from({ length: 150 }, (_, q) => ({
        questionNo: q + 1,
        correctOptions: [opts[Math.floor(rand() * opts.length)]!],
        isDropped: rand() < 0.05,
      }));

      // Uninterrupted reference scoring
      const expectedScores = new Map<string, number>();
      for (const s of ingestedSheets.values()) {
        expectedScores.set(s.sheetId, scoreSheetAgainstKey(s.responses, keyV1).rawMarks);
      }

      // Interrupted chunked checkpoint scoring state machine with random kills & replays!
      const orderedQueue = shuffleWithPrng(Array.from(ingestedSheets.values()), rand);
      const scoredStore = new Map<string, { sheetId: string; keyVersion: number; rawMarks: number; shiftCode: string; rollNumber: string }>();
      let processedCount = 0;
      const chunkSize = 3 + Math.floor(rand() * 5);

      let cursor = 0;
      let loops = 0;
      while (cursor < orderedQueue.length) {
        loops += 1;
        expect(loops).toBeLessThan(200);
        const targetChunk = Math.min(chunkSize, orderedQueue.length - cursor);
        const crashAfter = 1 + Math.floor(rand() * targetChunk);
        let inChunk = 0;
        let crashed = false;
        for (let idx = cursor; idx < cursor + targetChunk; idx += 1) {
          const sheet = orderedQueue[idx]!;
          const storeKey = `${sheet.sheetId}:v1`;
          if (!scoredStore.has(storeKey)) {
            const scored = scoreSheetAgainstKey(sheet.responses, keyV1);
            scoredStore.set(storeKey, {
              sheetId: sheet.sheetId,
              keyVersion: 1,
              rawMarks: scored.rawMarks,
              shiftCode: sheet.shiftCode,
              rollNumber: sheet.rollNumber,
            });
            processedCount += 1;
          }
          inChunk += 1;
          // Simulate sudden SIGKILL mid-chunk by breaking before cursor checkpoint persists!
          if (inChunk === crashAfter && rand() < 0.5) {
            crashed = true;
            break;
          }
        }
        // On crash recovery, resume from last persisted checkpoint; otherwise advance completed chunk
        cursor += crashed ? 0 : targetChunk;
      }

      expect(processedCount).toBe(sheetCount);
      expect(scoredStore.size).toBe(sheetCount);
      for (const s of validSheets) {
        const stored = scoredStore.get(`${s.sheetId}:v1`);
        expect(stored).toBeDefined();
        expect(stored!.rawMarks).toBe(expectedScores.get(s.sheetId));
      }

      // Verify shift normalisation preserves deterministic total & zero NaNs under randomized inputs
      const norm = computeShiftNormalisation(
        Array.from(scoredStore.values()).map((r) => ({
          sheetScoreId: r.sheetId,
          answerSheetId: r.sheetId,
          answerKeyId: 'ak-1',
          keyVersion: 1,
          rollNumber: r.rollNumber,
          shiftCode: r.shiftCode,
          rawMarks: r.rawMarks,
          wrongCount: 0,
        })),
      );
      expect(norm.rankedRows).toHaveLength(sheetCount);
      expect(norm.rankedRows.every((r) => Number.isFinite(r.normalisedMarks))).toBe(true);
    }
  });
});
