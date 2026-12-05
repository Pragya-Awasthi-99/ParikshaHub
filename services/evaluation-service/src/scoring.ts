import type { OmrChoice } from './omr';

export type AnswerOption = 'A' | 'B' | 'C' | 'D';

export interface AnswerKeyQuestion {
  questionNo: number;
  correctOptions: AnswerOption[];
  isDropped: boolean;
}

export interface QuestionBreakdownItem {
  questionNo: number;
  response: OmrChoice;
  outcome: 'CORRECT' | 'WRONG' | 'BLANK' | 'DROPPED';
  marks: number;
  correctOptions: AnswerOption[];
  isDropped: boolean;
}

export interface SheetRawScoreResult {
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  droppedCount: number;
  rawMarks: number;
  questionBreakdown: QuestionBreakdownItem[];
}

export function roundTo2Decimals(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Scores 150 OMR responses against 150 versioned key questions:
 * - Dropped question: +1 for every candidate (including BLANK).
 * - Blank response: 0 marks.
 * - Matches any option in `correctOptions`: +1 mark.
 * - Any other marked option: -0.25 marks.
 * Uses integer quarter-marks internally to avoid binary float accumulation drift.
 */
export function scoreSheetAgainstKey(
  responses: OmrChoice[],
  keyQuestions: AnswerKeyQuestion[],
): SheetRawScoreResult {
  if (responses.length !== 150) {
    throw new Error(`Expected 150 OMR responses, got ${responses.length}`);
  }
  if (keyQuestions.length !== 150) {
    throw new Error(`Expected 150 answer key questions, got ${keyQuestions.length}`);
  }

  const orderedKeys = [...keyQuestions].sort((a, b) => a.questionNo - b.questionNo);
  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let droppedCount = 0;
  let quarterMarks = 0;
  const questionBreakdown: QuestionBreakdownItem[] = [];

  for (let i = 0; i < 150; i += 1) {
    const keyQ = orderedKeys[i]!;
    if (keyQ.questionNo !== i + 1) {
      throw new Error(`Answer key missing or misaligned at question ${i + 1}`);
    }
    const resp = responses[i] ?? 'BLANK';

    if (keyQ.isDropped) {
      droppedCount += 1;
      quarterMarks += 4;
      questionBreakdown.push({
        questionNo: keyQ.questionNo,
        response: resp,
        outcome: 'DROPPED',
        marks: 1,
        correctOptions: keyQ.correctOptions,
        isDropped: true,
      });
      continue;
    }

    if (resp === 'BLANK') {
      blankCount += 1;
      questionBreakdown.push({
        questionNo: keyQ.questionNo,
        response: resp,
        outcome: 'BLANK',
        marks: 0,
        correctOptions: keyQ.correctOptions,
        isDropped: false,
      });
      continue;
    }

    if (keyQ.correctOptions.includes(resp as AnswerOption)) {
      correctCount += 1;
      quarterMarks += 4;
      questionBreakdown.push({
        questionNo: keyQ.questionNo,
        response: resp,
        outcome: 'CORRECT',
        marks: 1,
        correctOptions: keyQ.correctOptions,
        isDropped: false,
      });
    } else {
      wrongCount += 1;
      quarterMarks -= 1;
      questionBreakdown.push({
        questionNo: keyQ.questionNo,
        response: resp,
        outcome: 'WRONG',
        marks: -0.25,
        correctOptions: keyQ.correctOptions,
        isDropped: false,
      });
    }
  }

  return {
    correctCount,
    wrongCount,
    blankCount,
    droppedCount,
    rawMarks: roundTo2Decimals(quarterMarks / 4),
    questionBreakdown,
  };
}

export interface NormalisationInputRow {
  sheetScoreId: string;
  answerSheetId: string;
  answerKeyId: string;
  keyVersion: number;
  shiftCode: string;
  rollNumber: string;
  applicationId: string | null;
  candidateId: string | null;
  candidateDob: string | null;
  rawMarks: number;
  wrongCount: number;
}

export interface ShiftNormalisationStat {
  shiftCode: string;
  count: number;
  mean: number;
  stdDev: number;
  zeroStdDevFallback: boolean;
}

export interface NormalisedOutputRow extends NormalisationInputRow {
  normalisedMarks: number;
  meritRank: number;
}

export interface NormalisationComputationResult {
  totalSheets: number;
  overallMean: number;
  overallStdDev: number;
  zeroStdDevFallback: boolean;
  shiftStats: ShiftNormalisationStat[];
  rankedRows: NormalisedOutputRow[];
}

function meanAndPopStdDev(values: number[]): { mean: number; stdDev: number } {
  if (values.length === 0) return { mean: 0, stdDev: 0 };
  const sum = values.reduce((acc, v) => acc + v, 0);
  const mean = sum / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean, stdDev: Math.sqrt(variance) };
}

/**
 * Computes shift normalisation using population mean & standard deviation:
 *   normalised = ((raw - shiftMean) / shiftStdDev) * overallStdDev + overallMean
 * rounded to 2 decimal places.
 *
 * Explicit zero standard deviation handling:
 * - When a shift has `shiftStdDev === 0` (single candidate or identical raw marks),
 *   the Z-score term `(raw - shiftMean) / shiftStdDev` is defined as `0`, mapping
 *   everyone in that shift to `roundTo2Decimals(overallMean)` and flagging `zeroStdDevFallback = true`.
 *
 * Deterministic merit tie-breaking:
 * 1. normalisedMarks DESC
 * 2. wrongCount ASC
 * 3. candidateDob ASC (earlier DOB first; nulls last)
 * 4. applicationId ASC
 * 5. rollNumber ASC
 */
export function computeShiftNormalisation(
  rows: NormalisationInputRow[],
): NormalisationComputationResult {
  if (rows.length === 0) {
    throw new Error('Cannot compute normalisation for zero scored sheets');
  }

  const allRaw = rows.map((r) => r.rawMarks);
  const overall = meanAndPopStdDev(allRaw);

  const byShift = new Map<string, NormalisationInputRow[]>();
  for (const row of rows) {
    const arr = byShift.get(row.shiftCode) ?? [];
    arr.push(row);
    byShift.set(row.shiftCode, arr);
  }

  const shiftStatsMap = new Map<string, { mean: number; stdDev: number; fallback: boolean }>();
  const shiftStats: ShiftNormalisationStat[] = [];
  let anyZeroStdDev = overall.stdDev === 0;

  for (const shiftCode of [...byShift.keys()].sort()) {
    const shiftRows = byShift.get(shiftCode)!;
    const stats = meanAndPopStdDev(shiftRows.map((r) => r.rawMarks));
    const fallback = stats.stdDev === 0;
    if (fallback) anyZeroStdDev = true;
    shiftStatsMap.set(shiftCode, { mean: stats.mean, stdDev: stats.stdDev, fallback });
    shiftStats.push({
      shiftCode,
      count: shiftRows.length,
      mean: roundTo2Decimals(stats.mean),
      stdDev: roundTo2Decimals(stats.stdDev),
      zeroStdDevFallback: fallback,
    });
  }

  const unranked: Array<Omit<NormalisedOutputRow, 'meritRank'>> = rows.map((row) => {
    const s = shiftStatsMap.get(row.shiftCode)!;
    const rawNormalised =
      s.stdDev === 0
        ? overall.mean
        : ((row.rawMarks - s.mean) / s.stdDev) * overall.stdDev + overall.mean;

    return {
      ...row,
      normalisedMarks: roundTo2Decimals(rawNormalised),
    };
  });

  unranked.sort((a, b) => {
    if (b.normalisedMarks !== a.normalisedMarks) return b.normalisedMarks - a.normalisedMarks;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    const dobA = a.candidateDob ?? '9999-12-31';
    const dobB = b.candidateDob ?? '9999-12-31';
    if (dobA !== dobB) return dobA.localeCompare(dobB);
    const appA = a.applicationId ?? '';
    const appB = b.applicationId ?? '';
    if (appA !== appB) return appA.localeCompare(appB);
    return a.rollNumber.localeCompare(b.rollNumber);
  });

  const rankedRows: NormalisedOutputRow[] = unranked.map((row, idx) => ({
    ...row,
    meritRank: idx + 1,
  }));

  return {
    totalSheets: rows.length,
    overallMean: roundTo2Decimals(overall.mean),
    overallStdDev: roundTo2Decimals(overall.stdDev),
    zeroStdDevFallback: anyZeroStdDev,
    shiftStats,
    rankedRows,
  };
}

export interface QuestionChangeExplanation {
  questionNo: number;
  candidateResponse: OmrChoice;
  oldCorrectOptions: AnswerOption[];
  oldDropped: boolean;
  newCorrectOptions: AnswerOption[];
  newDropped: boolean;
  oldMarks: number;
  newMarks: number;
  deltaMarks: number;
  reason: string;
}

export function buildQuestionExplanations(
  oldBreakdown: QuestionBreakdownItem[],
  newBreakdown: QuestionBreakdownItem[],
): QuestionChangeExplanation[] {
  const newByQ = new Map(newBreakdown.map((item) => [item.questionNo, item]));
  const changes: QuestionChangeExplanation[] = [];

  for (const oldItem of oldBreakdown) {
    const newItem = newByQ.get(oldItem.questionNo);
    if (!newItem) continue;

    const sameOptions =
      oldItem.correctOptions.length === newItem.correctOptions.length &&
      oldItem.correctOptions.every((opt, i) => opt === newItem.correctOptions[i]);
    const ruleChanged = !sameOptions || oldItem.isDropped !== newItem.isDropped;
    const delta = roundTo2Decimals(newItem.marks - oldItem.marks);

    if (!ruleChanged && delta === 0) continue;

    let reason: string;
    if (newItem.isDropped && !oldItem.isDropped) {
      reason =
        delta === 0
          ? `Q${oldItem.questionNo} was dropped (+1.00 awarded to all candidates). Your response '${newItem.response}' was already awarded +1.00 (net change 0.00).`
          : `Q${oldItem.questionNo} was dropped (+1.00 awarded to all candidates regardless of response). Your response '${newItem.response}' changed from ${oldItem.marks.toFixed(2)} to +1.00 (delta ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}).`;
    } else if (delta > 0) {
      reason = `Q${oldItem.questionNo} key revised from [${oldItem.correctOptions.join(',')}] to [${newItem.correctOptions.join(',')}]: your response '${newItem.response}' changed from ${oldItem.outcome} (${oldItem.marks.toFixed(2)}) to ${newItem.outcome} (+${newItem.marks.toFixed(2)}), gain +${delta.toFixed(2)}.`;
    } else if (delta < 0) {
      reason = `Q${oldItem.questionNo} key revised from [${oldItem.correctOptions.join(',')}] to [${newItem.correctOptions.join(',')}]: your response '${newItem.response}' changed from ${oldItem.outcome} (+${oldItem.marks.toFixed(2)}) to ${newItem.outcome} (${newItem.marks.toFixed(2)}), change ${delta.toFixed(2)}.`;
    } else {
      reason = `Q${oldItem.questionNo} key revised from [${oldItem.correctOptions.join(',')}] to [${newItem.correctOptions.join(',')}]: your response '${newItem.response}' remained ${newItem.outcome} (${newItem.marks.toFixed(2)}), net change 0.00.`;
    }

    changes.push({
      questionNo: oldItem.questionNo,
      candidateResponse: newItem.response,
      oldCorrectOptions: oldItem.correctOptions,
      oldDropped: oldItem.isDropped,
      newCorrectOptions: newItem.correctOptions,
      newDropped: newItem.isDropped,
      oldMarks: oldItem.marks,
      newMarks: newItem.marks,
      deltaMarks: delta,
      reason,
    });
  }

  return changes;
}
