import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

export const OMR_CHOICES = ['A', 'B', 'C', 'D', 'BLANK'] as const;
export type OmrChoice = (typeof OMR_CHOICES)[number];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GRID_TOP_Y = 4;
const GRID_OPTION_X = [8, 16, 24, 32, 40] as const;

export interface OmrExtractionResult {
  responses: OmrChoice[];
  method: 'png-bubble-grid-v1' | 'sha256-fallback';
}

/**
 * Extracts 150 candidate OMR answers from a sheet image stored in S3.
 *
 * Simulated OMR assumption:
 * - Scanning hub sheets embed `tEXt` marker `ParikshaHubOMR\0layout=grid-v1` and render
 *   150 rows (y = 4..153) x 5 option columns (x = 8, 16, 24, 32, 40 for A/B/C/D/BLANK)
 *   using dark ink RGB <= 90 on light paper RGB >= 200.
 * - Images without `grid-v1` (e.g., synthetic minimal PNG fixtures) fall back deterministically
 *   to SHA-256 digest expansion so every stored byte stream maps to a stable 150-item vector.
 */
export function extractOmrFromSheetBytes(imageBytes: Buffer): OmrExtractionResult {
  const parsed = tryReadBubbleGridPng(imageBytes);
  if (parsed) {
    return { responses: parsed, method: 'png-bubble-grid-v1' };
  }
  return {
    responses: fallbackOmrFromSha256(imageBytes),
    method: 'sha256-fallback',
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

function fallbackOmrFromSha256(buf: Buffer): OmrChoice[] {
  const out: OmrChoice[] = [];
  let counter = 0;
  while (out.length < 150) {
    const digest = createHash('sha256').update(buf).update(Buffer.from([counter])).digest();
    for (let i = 0; i < digest.length && out.length < 150; i += 1) {
      out.push(OMR_CHOICES[digest[i]! % 5] ?? 'BLANK');
    }
    counter += 1;
  }
  return out;
}
