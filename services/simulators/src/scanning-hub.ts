import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const crcVal = crc32(Buffer.concat([typeBuf, data]));
  crcBuf.writeUInt32BE(crcVal, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const OMR_CHOICES = ['A', 'B', 'C', 'D', 'BLANK'] as const;
const GRID_TOP_Y = 4;
const GRID_OPTION_X = [8, 16, 24, 32, 40] as const;

export interface GenerateSheetParams {
  rollNumber: string;
  centreCode: string;
  shiftCode: string;
  sequenceNo: number;
  seed?: number;
  width?: number;
  height?: number;
  answers?: string[];
}

export function deriveDeterministicAnswers(params: {
  rollNumber: string;
  centreCode: string;
  shiftCode: string;
  seed: number;
}): string[] {
  const out: string[] = [];
  let block = 0;
  while (out.length < 150) {
    const digest = createHash('sha256')
      .update(`${params.rollNumber}|${params.centreCode}|${params.shiftCode}|${params.seed}|${block}`)
      .digest();
    for (let i = 0; i < digest.length && out.length < 150; i += 1) {
      out.push(OMR_CHOICES[digest[i]! % 5]!);
    }
    block += 1;
  }
  return out;
}

/**
 * Generates a deterministic, valid RGB PNG representing an OMR/answer sheet scan.
 * Paints a 150-row x 5-column (A/B/C/D/BLANK) optical bubble grid starting at y=4
 * with `tEXt` marker `ParikshaHubOMR=grid-v1`, so `evaluation-worker` extracts answers
 * directly from PNG pixel brightness. Output bytes depend solely on parameters/answers
 * (independent of timestamps) for repeatable checksums and deduplication.
 */
export function generateDeterministicSheetPng(params: GenerateSheetParams): {
  buffer: Buffer;
  sha256: string;
  answers: string[];
} {
  const width = Math.max(params.width ?? 64, 64);
  const height = Math.max(params.height ?? 160, 160);
  const seed = params.seed ?? 42;
  const answers =
    params.answers && params.answers.length === 150
      ? params.answers.map((a) => (OMR_CHOICES.includes(a as (typeof OMR_CHOICES)[number]) ? a : 'BLANK'))
      : deriveDeterministicAnswers({
          rollNumber: params.rollNumber,
          centreCode: params.centreCode,
          shiftCode: params.shiftCode,
          seed,
        });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter None
    const q = y - GRID_TOP_Y;
    const chosenOpt = q >= 0 && q < 150 ? answers[q] : null;
    const chosenX = chosenOpt
      ? (GRID_OPTION_X[OMR_CHOICES.indexOf(chosenOpt as (typeof OMR_CHOICES)[number])] ?? -1)
      : -1;

    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 3;
      const isBorder = x < 2 || y < 2 || x >= width - 2 || y >= height - 2;
      const isFilledBubble = chosenX !== -1 && x >= chosenX && x <= chosenX + 2;
      const isEmptyRing =
        chosenX !== -1 &&
        !isFilledBubble &&
        GRID_OPTION_X.some((ox) => x === ox || x === ox + 2) &&
        q % 2 === 0;

      if (isBorder) {
        raw[idx] = 20;
        raw[idx + 1] = 35;
        raw[idx + 2] = 75;
      } else if (isFilledBubble) {
        raw[idx] = 18;
        raw[idx + 1] = 20;
        raw[idx + 2] = 28;
      } else if (isEmptyRing) {
        raw[idx] = 210;
        raw[idx + 1] = 214;
        raw[idx + 2] = 222;
      } else {
        raw[idx] = 248;
        raw[idx + 1] = 249;
        raw[idx + 2] = 252;
      }
    }
  }

  const metaText = Buffer.from(
    `ParikshaHubOMR\0layout=grid-v1;roll=${params.rollNumber};centre=${params.centreCode};shift=${params.shiftCode};seed=${seed}`,
    'latin1',
  );
  const idat = deflateSync(raw, { level: 6 });

  const buffer = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', metaText),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256, answers };
}

export interface ScanningHubRunRecord {
  runId: string;
  hubCode: string;
  batchKey: string;
  batchId?: string;
  centreCode: string;
  shiftCode: string;
  status: 'COMPLETED' | 'INTERRUPTED' | 'FAILED';
  interruptedReason?: string;
  rollNumbers: string[];
  uploadedRollNumbers: string[];
  skippedRollNumbers: string[];
  deduplicatedRollNumbers: string[];
  corruptionRejectedRollNumbers: string[];
  resumed: boolean;
  duplicateOfBatchId?: string | null;
  startedAt: string;
  finishedAt: string;
  error?: string;
}

export function computeBatchManifestSha256(
  entries: Array<{ rollNumber: string; sha256: string }>,
): string {
  const canonical = [...entries]
    .sort((a, b) => a.rollNumber.localeCompare(b.rollNumber))
    .map((e) => `${e.rollNumber}:${e.sha256}`)
    .join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}
