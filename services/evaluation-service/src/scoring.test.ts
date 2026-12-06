import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractOmrFromSheetBytes, validateImageStructure, type OmrChoice } from './omr';
import {
  type AnswerKeyQuestion,
  buildQuestionExplanations,
  computeShiftNormalisation,
  roundTo2Decimals,
  scoreSheetAgainstKey,
} from './scoring';

function makeKey(overrides: Partial<AnswerKeyQuestion>[] = []): AnswerKeyQuestion[] {
  const byQ = new Map(overrides.map((o) => [o.questionNo!, o]));
  return Array.from({ length: 150 }, (_, idx) => {
    const qNo = idx + 1;
    const patch = byQ.get(qNo);
    return {
      questionNo: qNo,
      correctOptions: patch?.correctOptions ?? ['A'],
      isDropped: patch?.isDropped ?? false,
    };
  });
}

function buildTestGridPng(answers: OmrChoice[]): Buffer {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = 64;
  const height = 160;
  const opts: OmrChoice[] = ['A', 'B', 'C', 'D', 'BLANK'];
  const xs = [8, 16, 24, 32, 40];

  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    // CRC ignored by tryReadBubbleGridPng, write zeroed 4-byte trailer for helper compactness
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height, 248);
  for (let y = 0; y < height; y += 1) {
    raw[y * rowStride] = 0;
    const q = y - 4;
    if (q >= 0 && q < 150) {
      const optIdx = opts.indexOf(answers[q]!);
      const bx = xs[optIdx]!;
      const px = y * rowStride + 1 + bx * 3;
      raw[px] = 15;
      raw[px + 1] = 15;
      raw[px + 2] = 20;
    }
  }

  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from('ParikshaHubOMR\0layout=grid-v1', 'latin1')),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Scenario 10 scoring, OMR grid, normalisation, and merit tie-breaking', () => {
  it('scores +1, -0.25, 0 (blank), multi-correct, and dropped (+1 even for blank) against independent math', () => {
    // 100 'A' (correct), 20 'B' (wrong), 30 'BLANK' -> provisional = 100*1 - 20*0.25 = 95.00
    const responses: OmrChoice[] = [
      ...Array<OmrChoice>(100).fill('A'),
      ...Array<OmrChoice>(20).fill('B'),
      ...Array<OmrChoice>(30).fill('BLANK'),
    ];
    const provisionalKey = makeKey();
    const prov = scoreSheetAgainstKey(responses, provisionalKey);

    expect(prov.correctCount).toBe(100);
    expect(prov.wrongCount).toBe(20);
    expect(prov.blankCount).toBe(30);
    expect(prov.droppedCount).toBe(0);
    expect(prov.rawMarks).toBe(95);

    // Revise 3 answers + drop 1 question:
    // Q101 (candidate 'B', was wrong -0.25) -> multiple correct ['B', 'C'] => +1.00 (delta +1.25)
    // Q102 (candidate 'B', was wrong -0.25) -> single correct ['B'] => +1.00 (delta +1.25)
    // Q1  (candidate 'A', was right +1.00) -> revised to ['C'] => -0.25 (delta -1.25)
    // Q125 (candidate 'BLANK', was 0.00) -> dropped => +1.00 (delta +1.00)
    // Expected revised raw = 95 + 1.25 + 1.25 - 1.25 + 1.00 = 97.25
    const revisedKey = makeKey([
      { questionNo: 101, correctOptions: ['B', 'C'], isDropped: false },
      { questionNo: 102, correctOptions: ['B'], isDropped: false },
      { questionNo: 1, correctOptions: ['C'], isDropped: false },
      { questionNo: 125, correctOptions: ['A'], isDropped: true },
    ]);
    const rev = scoreSheetAgainstKey(responses, revisedKey);

    expect(rev.correctCount).toBe(101); // 100 - 1 + 2 = 101
    expect(rev.wrongCount).toBe(19); // 20 - 2 + 1 = 19
    expect(rev.blankCount).toBe(29); // 30 - 1 (Q125 dropped counts under droppedCount)
    expect(rev.droppedCount).toBe(1);
    expect(rev.rawMarks).toBe(97.25);

    const explanations = buildQuestionExplanations(prov.questionBreakdown, rev.questionBreakdown);
    expect(explanations.map((e) => e.questionNo)).toEqual([1, 101, 102, 125]);
    expect(explanations.map((e) => e.deltaMarks)).toEqual([-1.25, 1.25, 1.25, 1]);
  });

  it('computes exact normalisation formula, zero-SD handling, and prescribed tie-breaking', () => {
    // Shift 1 raw marks: [10, 20] -> shiftMean=15, popSD=5
    // Shift 2 raw marks: [30, 50] -> shiftMean=40, popSD=10
    // Overall: [10, 20, 30, 50] -> overallMean=27.5
    // variance = ((17.5^2 + 7.5^2 + 2.5^2 + 22.5^2) / 4) = (306.25 + 56.25 + 6.25 + 506.25)/4 = 875/4 = 218.75
    // overallSD = sqrt(218.75) = 14.7901994577...
    // Check C1 (S1, raw=10): z=-1 -> -1 * 14.790199 + 27.5 = 12.7098 -> 12.71
    // Check C2 (S1, raw=20): z=+1 -> +1 * 14.790199 + 27.5 = 42.2901 -> 42.29
    // Check C3 (S2, raw=30): z=-1 -> 12.71 (tie on normalisedMarks with C1! Fewer wrongs wins!)
    // Check C4 (S2, raw=50): z=+1 -> 42.29 (tie on normalisedMarks AND wrongCount with C2! Earlier DOB wins!)
    const overallSd = Math.sqrt(218.75);
    expect(roundTo2Decimals(27.5 + overallSd)).toBe(42.29);
    expect(roundTo2Decimals(27.5 - overallSd)).toBe(12.71);

    const norm = computeShiftNormalisation([
      {
        sheetScoreId: 's1',
        answerSheetId: 'a1',
        answerKeyId: 'k1',
        keyVersion: 2,
        shiftCode: 'SHIFT_1',
        rollNumber: 'R1',
        applicationId: '00000000-0000-0000-0000-000000000001',
        candidateId: '00000000-0000-0000-0000-000000000011',
        candidateDob: '1999-05-01',
        rawMarks: 10,
        wrongCount: 8,
      },
      {
        sheetScoreId: 's2',
        answerSheetId: 'a2',
        answerKeyId: 'k1',
        keyVersion: 2,
        shiftCode: 'SHIFT_1',
        rollNumber: 'R2',
        applicationId: '00000000-0000-0000-0000-000000000002',
        candidateId: '00000000-0000-0000-0000-000000000012',
        candidateDob: '2000-01-01', // younger DOB
        rawMarks: 20,
        wrongCount: 4,
      },
      {
        sheetScoreId: 's3',
        answerSheetId: 'a3',
        answerKeyId: 'k2',
        keyVersion: 2,
        shiftCode: 'SHIFT_2',
        rollNumber: 'R3',
        applicationId: '00000000-0000-0000-0000-000000000003',
        candidateId: '00000000-0000-0000-0000-000000000013',
        candidateDob: '2001-01-01',
        rawMarks: 30,
        wrongCount: 2, // fewer wrong than R1 (8)
      },
      {
        sheetScoreId: 's4',
        answerSheetId: 'a4',
        answerKeyId: 'k2',
        keyVersion: 2,
        shiftCode: 'SHIFT_2',
        rollNumber: 'R4',
        applicationId: '00000000-0000-0000-0000-000000000004',
        candidateId: '00000000-0000-0000-0000-000000000014',
        candidateDob: '1996-03-10', // earlier DOB than R2
        rawMarks: 50,
        wrongCount: 4, // tied wrongCount with R2
      },
    ]);

    expect(norm.overallMean).toBe(27.5);
    expect(norm.overallStdDev).toBe(14.79);
    expect(norm.zeroStdDevFallback).toBe(false);
    expect(norm.rankedRows.map((r) => ({ roll: r.rollNumber, norm: r.normalisedMarks, rank: r.meritRank }))).toEqual([
      { roll: 'R4', norm: 42.29, rank: 1 }, // earlier DOB beats R2
      { roll: 'R2', norm: 42.29, rank: 2 },
      { roll: 'R3', norm: 12.71, rank: 3 }, // fewer wrongs beats R1
      { roll: 'R1', norm: 12.71, rank: 4 },
    ]);

    // Zero standard deviation fallback (uniform shift marks -> z = 0 -> overallMean)
    const uniform = computeShiftNormalisation([
      {
        sheetScoreId: 'u1',
        answerSheetId: 'ua1',
        answerKeyId: 'k1',
        keyVersion: 1,
        shiftCode: 'SHIFT_1',
        rollNumber: 'U1',
        applicationId: '00000000-0000-0000-0000-000000000001',
        candidateId: null,
        candidateDob: '1999-01-01',
        rawMarks: 80,
        wrongCount: 0,
      },
      {
        sheetScoreId: 'u2',
        answerSheetId: 'ua2',
        answerKeyId: 'k1',
        keyVersion: 1,
        shiftCode: 'SHIFT_1',
        rollNumber: 'U2',
        applicationId: '00000000-0000-0000-0000-000000000002',
        candidateId: null,
        candidateDob: '1999-02-01',
        rawMarks: 80,
        wrongCount: 0,
      },
    ]);
    expect(uniform.zeroStdDevFallback).toBe(true);
    expect(uniform.rankedRows.every((r) => r.normalisedMarks === 80)).toBe(true);
  });

  it('extracts 150 OMR responses accurately from ParikshaHubOMR grid-v1 PNG pixels', () => {
    const expected = Array.from({ length: 150 }, (_, idx): OmrChoice => {
      const opts: OmrChoice[] = ['A', 'B', 'C', 'D', 'BLANK'];
      return opts[(idx * 3 + 1) % 5]!;
    });
    const png = buildTestGridPng(expected);
    const extracted = extractOmrFromSheetBytes(png);
    expect(extracted.method).toBe('png-bubble-grid-v1');
    expect(extracted.responses).toEqual(expected);

    // Unsupported/non-grid PNG must never invent synthetic answers
    const arbitraryPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);
    const unsupported = extractOmrFromSheetBytes(arbitraryPng);
    expect(unsupported.method).toBe('unsupported-unreadable');
    expect(unsupported.responses).toBeNull();
  });

  it('distinguishes structurally corrupt PNG/random bytes from valid images for Scenario 16 DLQ isolation', () => {
    const validPng = buildTestGridPng(Array<OmrChoice>(150).fill('A'));
    expect(validateImageStructure(validPng).valid).toBe(true);

    const truncatedPng = validPng.subarray(0, validPng.length - 12);
    const truncRes = validateImageStructure(truncatedPng);
    expect(truncRes.valid).toBe(false);
    expect(truncRes.reason).toBeTruthy();

    const randomGarbage = Buffer.from('corrupt-bytes-not-an-image');
    expect(validateImageStructure(randomGarbage).valid).toBe(false);
  });
});
