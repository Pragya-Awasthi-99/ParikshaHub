import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { isTransientNetworkError } from '@parikshahub/shared';

export type Opt = 'A' | 'B' | 'C' | 'D';
export type Choice = Opt | 'BLANK';

export async function jsonFetch<T>(
  url: string,
  init?: RequestInit,
  options?: { maxRetries?: number; baseDelayMs?: number },
): Promise<{ status: number; body: T; headers: Headers }> {
  const maxRetries = Math.max(options?.maxRetries ?? 4, 0);
  const baseDelayMs = Math.max(options?.baseDelayMs ?? 150, 25);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await fetch(url, init);
      const body = (await res.json().catch(() => ({}))) as T;
      return { status: res.status, body, headers: res.headers };
    } catch (err) {
      lastErr = err;
      const aborted =
        err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'TimeoutError');
      if (aborted || !isTransientNetworkError(err) || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = Math.min(baseDelayMs * 2 ** attempt, 2000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastErr;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function buildTestGridPng(responses: Choice[]): Buffer {
  const width = 48;
  const height = 160;
  const optionX = [8, 16, 24, 32, 40] as const;
  const opts: Choice[] = ['A', 'B', 'C', 'D', 'BLANK'];
  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height, 245);

  for (let y = 0; y < height; y += 1) {
    raw[y * rowStride] = 0;
  }
  for (let q = 0; q < 150; q += 1) {
    const rowStart = (4 + q) * rowStride;
    const choiceIdx = Math.max(0, opts.indexOf(responses[q] ?? 'BLANK'));
    const x = optionX[choiceIdx]!;
    const px = rowStart + 1 + x * 3;
    raw[px] = 20;
    raw[px + 1] = 20;
    raw[px + 2] = 20;
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from('ParikshaHubOMR\0layout=grid-v1', 'latin1')),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export async function loginStaff(appUrl: string, email: string, password: string): Promise<string> {
  const res = await jsonFetch<{ token: string }>(`${appUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200 || !res.body.token) {
    throw new Error(`Staff login failed (${email}): HTTP ${res.status}`);
  }
  return res.body.token;
}

export async function seedIsolatedAllocatedCohort(params: {
  appUrl: string;
  examUrl: string;
  testControlToken: string;
  correlationId: string;
  tag: string;
  countPerShift: number;
  shifts: Array<'SHIFT_1' | 'SHIFT_2'>;
  candidateIds?: string[];
}) {
  const { appUrl, examUrl, testControlToken, correlationId, tag, countPerShift, shifts, candidateIds } = params;
  const d1 = `D-${tag}-1`;
  const d2 = `D-${tag}-2`;
  const d3 = `D-${tag}-3`;

  const centreRes = await jsonFetch<{ id: string }>(`${examUrl}/api/v1/examination/centres`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    body: JSON.stringify({
      code: `C-${tag}`,
      name: `Cohort Centre ${tag}`,
      districtCode: d1,
      shifts: [
        {
          shiftCode: shifts[0]!,
          startsAt: '2026-12-20T09:00:00.000Z',
          totalSeats: countPerShift + 20,
          groundFloorSeats: 20,
          scribeSeats: 10,
        },
      ],
    }),
  });
  if (centreRes.status !== 201) {
    throw new Error(`Failed creating cohort centre: HTTP ${centreRes.status}`);
  }

  // Provision SHIFT_2 on separate district if 2 shifts requested so each shift maps deterministically by pref
  if (shifts.length > 1) {
    const c2Res = await jsonFetch(`${examUrl}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
      body: JSON.stringify({
        code: `C2-${tag}`,
        name: `Cohort Shift2 Centre ${tag}`,
        districtCode: d2,
        shifts: [
          {
            shiftCode: 'SHIFT_2',
            startsAt: '2026-12-21T09:00:00.000Z',
            totalSeats: countPerShift + 20,
            groundFloorSeats: 20,
            scribeSeats: 10,
          },
        ],
      }),
    });
    if (c2Res.status !== 201) {
      throw new Error(`Failed creating shift2 centre: HTTP ${c2Res.status}`);
    }
  }

  const totalCount = countPerShift * shifts.length;
  const baseMs = Date.UTC(2026, 10, 1, 9, 0, 0);
  const candidates: Array<{
    applicationId: string;
    applicationNumber: string;
    candidateId: string;
    shiftCode: string;
  }> = [];
  const bulkApplicants: Array<Record<string, unknown>> = [];

  for (let sIdx = 0; sIdx < shifts.length; sIdx += 1) {
    const shiftCode = shifts[sIdx]!;
    const targetDist = sIdx === 0 ? d1 : d2;
    const altDist = sIdx === 0 ? d2 : d1;

    for (let i = 0; i < countPerShift; i += 1) {
      const idx = sIdx * countPerShift + i;
      const appId = randomUUID();
      const candId = candidateIds?.[idx] ?? randomUUID();
      const appNum = `BULK-${tag}-${idx}`;
      candidates.push({ applicationId: appId, applicationNumber: appNum, candidateId: candId, shiftCode });
      bulkApplicants.push({
        applicationId: appId,
        applicationNumber: appNum,
        candidateId: candId,
        fullName: `Cohort Candidate ${idx}`,
        dob: `199${idx % 9}-0${(idx % 9) + 1}-15`,
        districtPref1: targetDist,
        districtPref2: altDist,
        districtPref3: d3,
        requiresGroundFloor: false,
        requiresScribe: false,
        submittedAt: new Date(baseMs + idx * 1000).toISOString(),
        confirmedAt: new Date(baseMs + idx * 1000 + 250).toISOString(),
      });
    }
  }

  // Also ensure single centre has single shift if shifts.length > 1: remove SHIFT_2 from C-${tag} cleanly by only sending SHIFT_1 there
  const seedRes = await jsonFetch<{ inserted: number }>(`${examUrl}/internal/examination/applicants/bulk`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-test-control-token': testControlToken,
      'x-correlation-id': correlationId,
    },
    body: JSON.stringify({ applicants: bulkApplicants }),
  });
  if (seedRes.status !== 201 || seedRes.body.inserted !== totalCount) {
    throw new Error(`Bulk seed failed: HTTP ${seedRes.status}`);
  }

  const runReq = await jsonFetch<{ id: string }>(`${examUrl}/api/v1/examination/allocations/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    body: JSON.stringify({
      districtCodes: [d1, d2, d3],
      applicationIds: candidates.map((c) => c.applicationId),
    }),
  });
  if (runReq.status !== 202) {
    throw new Error(`Allocation trigger failed: HTTP ${runReq.status}`);
  }

  const deadline = Date.now() + 30_000;
  let done = false;
  while (Date.now() < deadline) {
    const r = await jsonFetch<{ status: string }>(`${examUrl}/api/v1/examination/allocations/runs/${runReq.body.id}`);
    if (r.status === 200 && r.body.status === 'COMPLETED') {
      done = true;
      break;
    }
    await new Promise((res) => setTimeout(res, 200));
  }
  if (!done) throw new Error('Timed out waiting for cohort allocation run');

  const allocated: Array<{
    applicationId: string;
    candidateId: string;
    rollNumber: string;
    centreCode: string;
    shiftCode: string;
  }> = [];

  for (const c of candidates) {
    const res = await jsonFetch<{
      allocation: { rollNumber: string; centreShift: { shiftCode: string; centre: { code: string } } } | null;
    }>(`${examUrl}/api/v1/examination/allocations/by-application/${c.applicationId}`);
    if (res.status !== 200 || !res.body.allocation) {
      throw new Error(`Missing allocation for cohort application ${c.applicationId}`);
    }
    allocated.push({
      applicationId: c.applicationId,
      candidateId: c.candidateId,
      rollNumber: res.body.allocation.rollNumber,
      centreCode: res.body.allocation.centreShift.centre.code,
      shiftCode: res.body.allocation.centreShift.shiftCode,
    });
  }

  return { appUrl, d1, d2, d3, allocated };
}
