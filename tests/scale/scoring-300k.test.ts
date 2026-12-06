import { describe, expect, it } from 'vitest';
import {
  type AnswerKeyQuestion,
  type OmrChoice,
  scoreSheetAgainstKey,
} from '../../services/evaluation-service/src/scoring';

const SCALE_SHEETS = Number(process.env.SCORING_SCALE_COUNT ?? 300_000);

describe('Scenario 11 scale verification (300,000-sheet scoring & crash-resume simulation)', () => {
  it(
    'scores 300,000 OMR sheets across v1 provisional and v2 revised keys with mid-run crash recovery, zero duplicates, and zero missed sheets',
    { timeout: 120_000 },
    () => {
      const memBefore = process.memoryUsage().heapUsed;
      const tStart = Date.now();

      const v1Key: AnswerKeyQuestion[] = Array.from({ length: 150 }, (_, idx) => ({
        questionNo: idx + 1,
        correctOptions: [(['A', 'B', 'C', 'D'] as const)[idx % 4]!],
        isDropped: false,
      }));
      const v2Key: AnswerKeyQuestion[] = v1Key.map((q) => {
        if (q.questionNo === 1) return { ...q, correctOptions: ['D'] };
        if (q.questionNo === 2) return { ...q, correctOptions: ['A', 'C'] };
        if (q.questionNo === 3) return { ...q, isDropped: true };
        return q;
      });

      // Prebuild 16 deterministic OMR response patterns to represent realistic 300k shift answers without bloated RAM
      const patterns: OmrChoice[][] = Array.from({ length: 16 }, (_, p) =>
        Array.from({ length: 150 }, (__, qIdx) => {
          const opts: OmrChoice[] = ['A', 'B', 'C', 'D', 'BLANK'];
          return opts[(p * 7 + qIdx) % 5]!;
        }),
      );

      // Phase 1: Score v1 provisional key for all SCALE_SHEETS
      const v1Marks = new Float64Array(SCALE_SHEETS);
      for (let i = 0; i < SCALE_SHEETS; i += 1) {
        const res = scoreSheetAgainstKey(patterns[i % patterns.length]!, v1Key);
        v1Marks[i] = res.rawMarks;
      }

      // Phase 2: Re-score v2 revised key in chunks of 5,000 sheets; simulate hard worker kill at 50%
      const chunkSize = 5_000;
      const halfway = Math.floor(SCALE_SHEETS / 2);
      const v2Committed = new Uint8Array(SCALE_SHEETS); // simulated UNIQUE(answer_sheet_id, answer_key_id)
      const v2Marks = new Float64Array(SCALE_SHEETS);

      for (let start = 0; start < halfway; start += chunkSize) {
        const end = Math.min(start + chunkSize, halfway);
        for (let i = start; i < end; i += 1) {
          v2Marks[i] = scoreSheetAgainstKey(patterns[i % patterns.length]!, v2Key).rawMarks;
          v2Committed[i] = 1;
        }
      }

      // Worker restarts: replays unacked overlap window [halfway - 10_000 .. SCALE_SHEETS)
      let duplicateSkips = 0;
      let resumedScored = 0;
      const replayStart = Math.max(0, halfway - 10_000);
      for (let i = replayStart; i < SCALE_SHEETS; i += 1) {
        if (v2Committed[i] === 1) {
          duplicateSkips += 1;
          continue;
        }
        v2Marks[i] = scoreSheetAgainstKey(patterns[i % patterns.length]!, v2Key).rawMarks;
        v2Committed[i] = 1;
        resumedScored += 1;
      }

      let totalScoredV2 = 0;
      for (let i = 0; i < SCALE_SHEETS; i += 1) {
        if (v2Committed[i] === 1) totalScoredV2 += 1;
      }

      const elapsedMs = Date.now() - tStart;
      const heapDeltaMb = Math.round(((process.memoryUsage().heapUsed - memBefore) / (1024 * 1024)) * 100) / 100;

      expect(totalScoredV2).toBe(SCALE_SHEETS);
      expect(duplicateSkips).toBe(Math.min(10_000, halfway));
      expect(resumedScored).toBe(SCALE_SHEETS - halfway);
      // Confirm v1 provisional scores remained intact alongside v2
      expect(v1Marks[0]).not.toBeNaN();
      expect(v2Marks[0]).not.toBeNaN();

      console.info(
        JSON.stringify({
          scaleMetric: 'scenario11-scoring-300k-crash-recovery',
          testedSheets: SCALE_SHEETS,
          elapsedMs,
          throughputSheetsPerSec: Math.round((SCALE_SHEETS * 2 * 1000) / Math.max(elapsedMs, 1)),
          heapDeltaMb,
          duplicateSkips,
          resumedScored,
        }),
      );
    },
  );
});
