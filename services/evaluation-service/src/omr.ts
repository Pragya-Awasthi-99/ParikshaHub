import { inflateSync } from 'node:zlib';

export const OMR_CHOICES = ['A', 'B', 'C', 'D', 'BLANK'] as const;
export type OmrChoice = (typeof OMR_CHOICES)[number];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GRID_TOP_Y = 4;
const GRID_OPTION_X = [8, 16, 24, 32, 40] as const;

export type OmrExtractionResult =
  | {
      responses: OmrChoice[];
      method: 'png-bubble-grid-v1';
    }
  | {
      responses: null;
      method: 'unsupported-unreadable';
      reason: string;
    };

/**
 * Extracts 150 candidate OMR answers from a sheet image stored in S3.
 *
 * Strict integrity policy:
 * - Scanning hub sheets embed `tEXt` marker `ParikshaHubOMR\0layout=grid-v1` and render
 *   150 rows (y = 4..153) x 5 option columns (x = 8, 16, 24, 32, 40 for A/B/C/D/BLANK)
 *   using dark ink RGB <= 90 on light paper RGB >= 200.
 * - Arbitrary, unreadable, or unsupported images are NEVER converted into synthetic answers;
 *   they return `responses: null` so `evaluation-worker` marks them `REQUIRES_REVIEW`.
 */
export function validateImageStructure(buf: Buffer): { valid: boolean; reason?: string } {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    let sawIhdr = false;
    let sawIend = false;
    const idatChunks: Buffer[] = [];
    let offset = 8;

    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buf.length) {
        return { valid: false, reason: `Truncated PNG chunk (${type})` };
      }
      const data = buf.subarray(dataStart, dataEnd);
      if (type === 'IHDR') {
        if (length < 13) return { valid: false, reason: 'Invalid PNG IHDR chunk length' };
        sawIhdr = true;
      } else if (type === 'IDAT') {
        idatChunks.push(data);
      } else if (type === 'IEND') {
        sawIend = true;
        break;
      }
      offset = dataEnd + 4;
    }

    if (!sawIhdr || !sawIend || idatChunks.length === 0) {
      return { valid: false, reason: 'Incomplete PNG chunks (missing IHDR, IDAT, or IEND)' };
    }
    try {
      inflateSync(Buffer.concat(idatChunks));
    } catch {
      return { valid: false, reason: 'Corrupt PNG IDAT zlib stream' };
    }
    return { valid: true };
  }

  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (isJpg) {
    if (buf.length < 32 || !buf.includes(Buffer.from([0xff, 0xd9]))) {
      return { valid: false, reason: 'Truncated or incomplete JPEG image stream' };
    }
    return { valid: true };
  }

  return { valid: false, reason: 'Unsupported or corrupt image magic bytes (expected PNG or JPEG)' };
}

export function extractOmrFromSheetBytes(imageBytes: Buffer): OmrExtractionResult {
  const parsed = tryReadBubbleGridPng(imageBytes);
  if (parsed) {
    return { responses: parsed, method: 'png-bubble-grid-v1' };
  }
  return {
    responses: null,
    method: 'unsupported-unreadable',
    reason: 'Image lacks valid ParikshaHubOMR=grid-v1 bubble layout or is unreadable',
  };
}

function tryReadBubbleGridPng(buf: Buffer): OmrChoice[] | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let hasGridMarker = false;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR' && length >= 13) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === 'tEXt') {
      const text = data.toString('latin1');
      if (text.startsWith('ParikshaHubOMR\0') && text.includes('layout=grid-v1')) {
        hasGridMarker = true;
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!hasGridMarker || width < 48 || height < GRID_TOP_Y + 150 || bitDepth !== 8 || colorType !== 2) {
    return null;
  }

  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }

  const rowStride = 1 + width * 3;
  if (raw.length < rowStride * height) {
    return null;
  }

  const responses: OmrChoice[] = [];
  for (let q = 0; q < 150; q += 1) {
    const y = GRID_TOP_Y + q;
    const rowStart = y * rowStride;
    if (raw[rowStart] !== 0) {
      return null;
    }

    let bestOptIdx = 4; // default BLANK
    let lowestBrightness = Number.POSITIVE_INFINITY;
    for (let optIdx = 0; optIdx < GRID_OPTION_X.length; optIdx += 1) {
      const x = GRID_OPTION_X[optIdx]!;
      const px = rowStart + 1 + x * 3;
      const brightness = (raw[px]! + raw[px + 1]! + raw[px + 2]!) / 3;
      if (brightness < lowestBrightness) {
        lowestBrightness = brightness;
        bestOptIdx = optIdx;
      }
    }
    responses.push(OMR_CHOICES[bestOptIdx] ?? 'BLANK');
  }

  return responses;
}
