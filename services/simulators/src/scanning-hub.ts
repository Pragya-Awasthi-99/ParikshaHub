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

export interface GenerateSheetParams {
  rollNumber: string;
  centreCode: string;
  shiftCode: string;
  sequenceNo: number;
  seed?: number;
  width?: number;
  height?: number;
}

/**
 * Generates a deterministic, valid RGB PNG representing an OMR/answer sheet scan.
 * Output bytes and SHA-256 digest depend solely on rollNumber, centreCode, shiftCode, and seed
 * (independent of timestamps) so retries and duplicate-hub uploads produce verifiable digests.
 */
export function generateDeterministicSheetPng(params: GenerateSheetParams): {
  buffer: Buffer;
  sha256: string;
} {
  const width = params.width ?? 64;
  const height = params.height ?? 64;
  const seed = params.seed ?? 42;
  const digest = createHash('sha256')
    .update(`${params.rollNumber}|${params.centreCode}|${params.shiftCode}|${seed}`)
    .digest();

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
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 3;
      const bitIndex = ((y >> 2) * 16 + (x >> 2)) % 256;
      const byteVal = digest[bitIndex >> 3]!;
      const filled = ((byteVal >> (bitIndex & 7)) & 1) === 1;
      const isBorder = x < 2 || y < 2 || x >= width - 2 || y >= height - 2;
      if (isBorder) {
        raw[idx] = 20;
        raw[idx + 1] = 35;
        raw[idx + 2] = 75;
      } else if (filled && x % 4 < 3 && y % 4 < 3) {
        raw[idx] = 25;
        raw[idx + 1] = 25;
        raw[idx + 2] = 35;
      } else {
        raw[idx] = 248;
        raw[idx + 1] = 249;
        raw[idx + 2] = 252;
      }
    }
  }

  const metaText = Buffer.from(
    `ParikshaHubSheet\0roll=${params.rollNumber};centre=${params.centreCode};shift=${params.shiftCode};seed=${seed}`,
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
  return { buffer, sha256 };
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
