import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const APP_URL = process.env.APPLICATION_URL ?? 'http://localhost:4001';
const EXAM_URL = process.env.EXAMINATION_URL ?? 'http://localhost:4002';
const EVAL_URL = process.env.EVALUATION_URL ?? 'http://localhost:4003';
const SIM_URL = process.env.SIMULATORS_URL ?? 'http://localhost:4010';
const TOKEN = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';

async function waitForEligible(appId: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/by-application/${appId}`);
    if (res.status === 200) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for eligible applicant ${appId}`);
}

async function waitForAllocationRun(runId: string) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EXAM_URL}/api/v1/examination/allocations/runs/${runId}`);
    if (res.status === 200) {
      const body = (await res.json()) as { status: string; allocatedCount: number };
      if (body.status === 'COMPLETED' || body.status === 'FAILED') return body;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for allocation run ${runId}`);
}

async function waitForBatchIngested(batchId: string, expectedStored: number) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${EVAL_URL}/api/v1/evaluation/batches/${batchId}`);
    if (res.status === 200) {
      const body = (await res.json()) as {
        effectiveStatus: string;
        storedCount: number;
        ingestedCount: number;
        duplicateBatchHits: number;
      };
      if (body.storedCount === expectedStored && body.ingestedCount === expectedStored) {
        return body;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for evaluation batch ${batchId} to reach ${expectedStored} ingested sheets`);
}

describe('Scenario 7: Resumable and duplicate-safe answer sheet ingestion', () => {
  it('survives mid-batch and mid-chunk network drops, rejects bad checksums and fake rolls, deduplicates duplicate batches, and ingests all sheets via RabbitMQ + S3 without wiping prior data', { timeout: 90_000 }, async () => {
    const tag = randomUUID().slice(0, 6).toUpperCase();
    const pref1 = `D7-${tag}`;
    const pref2 = `D8-${tag}`;
    const pref3 = `D9-${tag}`;
    const centreCode = `S7-${tag}`;
    const batchKey = `BATCH-S7-${tag}`;
    const dupBatchKey = `BATCH-S7-DUP-${tag}`;

    // Snapshot pre-existing centre count to verify isolation (NO DB reset!)
    const preCentresRes = await fetch(`${EXAM_URL}/api/v1/examination/centres`);
    expect(preCentresRes.status).toBe(200);
    const preCentres = (await preCentresRes.json()) as { items: Array<{ code: string }> };

    // 1. Provision isolated centre serving only pref1
    const centreRes = await fetch(`${EXAM_URL}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: centreCode,
        name: `Scenario 7 Isolated Centre ${tag}`,
        districtCode: pref1,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-21T09:00:00.000Z',
            totalSeats: 25,
            groundFloorSeats: 10,
            scribeSeats: 5,
          },
        ],
      }),
    });
    expect(centreRes.status).toBe(201);

    // 2. Register real integrated candidate -> submit waiver app -> wait for exam_db sync
    const candRes = await fetch(`${APP_URL}/api/v1/candidates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `s7-int-${tag.toLowerCase()}@example.test`,
        phone: '9800077777',
        fullName: 'Meera Scenario Seven',
        dob: '1999-07-14',
        category: 'SC',
      }),
    });
    expect(candRes.status).toBe(201);
    const cand = (await candRes.json()) as { id: string };

    const appRes = await fetch(`${APP_URL}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        candidateId: cand.id,
        districtPref1: pref1,
        districtPref2: pref2,
        districtPref3: pref3,
      }),
    });
    expect(appRes.status).toBe(201);
    const app = (await appRes.json()) as { id: string };
    await waitForEligible(app.id);

    // 3. Seed 9 more applicants into the same isolated district and allocate incrementally
    const nowIso = new Date().toISOString();
    const seedRes = await fetch(`${EXAM_URL}/internal/examination/applicants/bulk`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-control-token': TOKEN,
      },
      body: JSON.stringify({
        applicants: Array.from({ length: 9 }, (_, i) => ({
          applicationId: randomUUID(),
          applicationNumber: `S7-${tag}-${String(i + 2).padStart(3, '0')}`,
          candidateId: randomUUID(),
          fullName: `S7 Candidate ${i + 2}`,
          dob: '1998-05-05',
          districtPref1: pref1,
          districtPref2: pref2,
          districtPref3: pref3,
          requiresGroundFloor: false,
          requiresScribe: false,
          submittedAt: nowIso,
          confirmedAt: nowIso,
        })),
      }),
    });
    expect(seedRes.status).toBe(201);

    const allocRunRes = await fetch(`${EXAM_URL}/api/v1/examination/allocations/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ incremental: true }),
    });
    expect(allocRunRes.status).toBe(202);
    const allocRun = (await allocRunRes.json()) as { id: string };
    const allocDone = await waitForAllocationRun(allocRun.id);
    expect(allocDone.status).toBe('COMPLETED');

    const allocsRes = await fetch(
      `${EXAM_URL}/api/v1/examination/allocations?centreCode=${encodeURIComponent(centreCode)}&limit=50`,
    );
    expect(allocsRes.status).toBe(200);
    const allocs = (await allocsRes.json()) as {
      count: number;
      items: Array<{ rollNumber: string }>;
    };
    expect(allocs.count).toBe(10);
    const rollNumbers = allocs.items.map((a) => a.rollNumber);

    // 4. First upload attempt interrupts after 5 sheets
    const interruptedRes = await fetch(`${SIM_URL}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: `HUB-A-${tag}`,
        batchKey,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: 42,
        abortAfterSheets: 5,
      }),
    });
    expect(interruptedRes.status).toBe(503);
    const interruptedBody = (await interruptedRes.json()) as {
      status: string;
      batchId: string;
      uploadedRollNumbers: string[];
      remainingRollNumbers: string[];
    };
    expect(interruptedBody.status).toBe('INTERRUPTED');
    expect(interruptedBody.uploadedRollNumbers).toHaveLength(5);
    expect(interruptedBody.remainingRollNumbers).toHaveLength(5);

    const partialStatusRes = await fetch(
      `${EVAL_URL}/api/v1/evaluation/batches/${interruptedBody.batchId}`,
    );
    expect(partialStatusRes.status).toBe(200);
    const partialStatus = (await partialStatusRes.json()) as {
      status: string;
      receivedCount: number;
      storedCount: number;
    };
    expect(partialStatus.status).toBe('UPLOADING');
    expect(partialStatus.receivedCount).toBe(5);
    expect(partialStatus.storedCount).toBe(5);

    // 5. Simulate byte-chunk drop on roll #6, confirm premature commit returns 409 with missingChunkIndices
    const chunkDropRes = await fetch(`${SIM_URL}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: `HUB-A-${tag}`,
        batchKey,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: 42,
        useChunkedTransfer: true,
        chunkSizeBytes: 128,
        abortAfterChunks: 2,
      }),
    });
    expect(chunkDropRes.status).toBe(503);
    const chunkDropBody = (await chunkDropRes.json()) as {
      interruptedReason: string;
      partialRollNumber: string;
      chunksSent: number;
      totalChunks: number;
    };
    expect(chunkDropBody.interruptedReason).toBe('SIMULATED_CHUNK_DROP');
    expect(chunkDropBody.partialRollNumber).toBe(rollNumbers[5]);
    expect(chunkDropBody.chunksSent).toBe(2);
    expect(chunkDropBody.totalChunks).toBeGreaterThan(2);

    const prematureCommit = await fetch(
      `${EVAL_URL}/api/v1/evaluation/batches/${interruptedBody.batchId}/sheets/${encodeURIComponent(
        chunkDropBody.partialRollNumber,
      )}/commit`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sequenceNo: 6,
          imageSha256: '0'.repeat(64),
        }),
      },
    );
    expect(prematureCommit.status).toBe(409);
    const prematureBody = (await prematureCommit.json()) as {
      details?: { missingChunkIndices?: number[] };
    };
    expect(prematureBody.details?.missingChunkIndices?.length).toBeGreaterThan(0);

    // 6. Reject unknown / unallocated roll number with 404
    const fakeBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const fakeSha = createHash('sha256').update(fakeBytes).digest('hex');
    const badRollRes = await fetch(
      `${EVAL_URL}/api/v1/evaluation/batches/${interruptedBody.batchId}/sheets`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rollNumber: `2026-FAKE-${tag}`,
          sequenceNo: 99,
          imageSha256: fakeSha,
          imageBase64: fakeBytes.toString('base64'),
        }),
      },
    );
    expect(badRollRes.status).toBe(404);

    // 7. Resume original batch (skips 5 already uploaded, finishes chunked roll #6 + remaining, tests 1 checksum failure & retry)
    const resumeRes = await fetch(`${SIM_URL}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: `HUB-A-${tag}`,
        batchKey,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: 42,
        corruptAtIndex: 7,
        retryAfterCorruption: true,
      }),
    });
    expect(resumeRes.status).toBe(200);
    const resumeBody = (await resumeRes.json()) as {
      status: string;
      resumed: boolean;
      skippedRollNumbers: string[];
      uploadedRollNumbers: string[];
      corruptionRejectedRollNumbers: string[];
    };
    expect(resumeBody.status).toBe('COMPLETED');
    expect(resumeBody.resumed).toBe(true);
    expect(resumeBody.skippedRollNumbers).toHaveLength(5);
    expect(resumeBody.uploadedRollNumbers).toHaveLength(5);
    expect(resumeBody.corruptionRejectedRollNumbers).toEqual([rollNumbers[7]]);

    const ingestedBatch = await waitForBatchIngested(interruptedBody.batchId, 10);
    expect(ingestedBatch.effectiveStatus).toBe('INGESTED');

    // 8. Submit duplicate batch from second hub -> detected & deduplicated across all 10 rolls
    const dupRes = await fetch(`${SIM_URL}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hubCode: `HUB-B-${tag}`,
        batchKey: dupBatchKey,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: 42,
      }),
    });
    expect(dupRes.status).toBe(200);
    const dupBody = (await dupRes.json()) as {
      duplicateOfBatchId: string | null;
      deduplicatedRollNumbers: string[];
      batchStatus: { storedCount: number; deduplicatedCount: number };
    };
    expect(dupBody.duplicateOfBatchId).toBe(interruptedBody.batchId);
    expect(dupBody.deduplicatedRollNumbers).toHaveLength(10);
    expect(dupBody.batchStatus.storedCount).toBe(0);
    expect(dupBody.batchStatus.deduplicatedCount).toBe(10);

    // 9. Verify exact count of ingested AnswerSheets in evaluation-service (10, no duplicates, duplicateUploadCount >= 1)
    const sheetsRes = await fetch(
      `${EVAL_URL}/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(centreCode)}&limit=50`,
    );
    expect(sheetsRes.status).toBe(200);
    const sheetsBody = (await sheetsRes.json()) as {
      count: number;
      items: Array<{
        rollNumber: string;
        ingestionStatus: string;
        duplicateUploadCount: number;
        s3Key: string;
      }>;
    };
    expect(sheetsBody.count).toBe(10);
    for (const s of sheetsBody.items) {
      expect(s.ingestionStatus).toBe('INGESTED');
      expect(s.duplicateUploadCount).toBeGreaterThanOrEqual(1);
      expect(s.s3Key).toContain(s.rollNumber);
    }

    // 10. Confirm pre-existing centres are still preserved
    const postCentresRes = await fetch(`${EXAM_URL}/api/v1/examination/centres`);
    const postCentres = (await postCentresRes.json()) as { items: Array<{ code: string }> };
    expect(postCentres.items.length).toBe(preCentres.items.length + 1);
  });
});
