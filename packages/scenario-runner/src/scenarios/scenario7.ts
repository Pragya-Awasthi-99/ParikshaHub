import { randomUUID } from 'node:crypto';
import type { ScenarioContext, ScenarioResult } from '../runner';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

export async function runScenario7(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];
  const appBase = ctx.endpoints.application;
  const examBase = ctx.endpoints.examination;
  const evalBase = ctx.endpoints.evaluation;
  const simBase = ctx.endpoints.simulators;
  const tag = `${Math.floor(ctx.rand() * 0xfffff).toString(16).toUpperCase().padStart(5, '0')}`;
  const pref1 = `R7-${tag}`;
  const pref2 = `R8-${tag}`;
  const pref3 = `R9-${tag}`;
  const centreCode = `S7RUN-${tag}`;
  const batchKey = `S7-BATCH-${ctx.seed}-${tag}`;

  try {
    // 1. Provision isolated centre (never resets dev DB!)
    const centre = await jsonFetch(`${examBase}/api/v1/examination/centres`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        code: centreCode,
        name: `Scenario 7 Runner Centre ${tag}`,
        districtCode: pref1,
        shifts: [
          {
            shiftCode: 'SHIFT_1',
            startsAt: '2026-12-21T09:00:00.000Z',
            totalSeats: 30,
            groundFloorSeats: 10,
            scribeSeats: 5,
          },
        ],
      }),
    });

    // 2. Register real integrated candidate + submit fee-waiver application
    const cand = await jsonFetch<{ id: string }>(`${appBase}/api/v1/candidates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        email: `s7run-${ctx.seed}-${tag.toLowerCase()}@example.test`,
        phone: '9800070001',
        fullName: 'Kiran Runner Seven',
        dob: '1999-02-10',
        category: 'SC',
      }),
    });

    const app = await jsonFetch<{ id: string }>(`${appBase}/api/v1/applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        candidateId: cand.body.id,
        districtPref1: pref1,
        districtPref2: pref2,
        districtPref3: pref3,
      }),
    });

    for (let i = 0; i < 40; i += 1) {
      const check = await jsonFetch(
        `${examBase}/api/v1/examination/allocations/by-application/${app.body.id}`,
      );
      if (check.status === 200) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    // 3. Seed 11 additional applicants and allocate incrementally
    const nowIso = new Date().toISOString();
    await jsonFetch(`${examBase}/internal/examination/applicants/bulk`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-control-token': ctx.testControlToken,
        'x-correlation-id': ctx.correlationId,
      },
      body: JSON.stringify({
        applicants: Array.from({ length: 11 }, (_, i) => ({
          applicationId: randomUUID(),
          applicationNumber: `S7R-${tag}-${i + 2}`,
          candidateId: randomUUID(),
          fullName: `Runner S7 Applicant ${i + 2}`,
          dob: '1998-06-15',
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

    const allocRun = await jsonFetch<{ id: string }>(
      `${examBase}/api/v1/examination/allocations/run`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
        body: JSON.stringify({ incremental: true }),
      },
    );

    for (let i = 0; i < 60; i += 1) {
      const runPoll = await jsonFetch<{ status: string }>(
        `${examBase}/api/v1/examination/allocations/runs/${allocRun.body.id}`,
      );
      if (runPoll.body.status === 'COMPLETED' || runPoll.body.status === 'FAILED') break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const allocs = await jsonFetch<{ count: number; items: Array<{ rollNumber: string }> }>(
      `${examBase}/api/v1/examination/allocations?centreCode=${encodeURIComponent(centreCode)}&limit=50`,
    );
    const rollNumbers = (allocs.body.items ?? []).map((i) => i.rollNumber);

    checks.push({
      name: 'isolated-candidates-allocated',
      passed: centre.status === 201 && rollNumbers.length === 12,
      detail: `centre=${centreCode}, allocated=${rollNumbers.length}`,
    });

    // 4. Upload batch with simulated network drop after 6 sheets
    const interrupted = await jsonFetch<{
      status: string;
      batchId: string;
      uploadedRollNumbers: string[];
      remainingRollNumbers: string[];
    }>(`${simBase}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        hubCode: `HUB-R1-${tag}`,
        batchKey,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: ctx.seed,
        abortAfterSheets: 6,
      }),
    });

    checks.push({
      name: 'hub-upload-interrupted-mid-batch',
      passed:
        interrupted.status === 503 &&
        interrupted.body.status === 'INTERRUPTED' &&
        interrupted.body.uploadedRollNumbers?.length === 6 &&
        interrupted.body.remainingRollNumbers?.length === 6,
      detail: `uploaded=${interrupted.body.uploadedRollNumbers?.length}, remaining=${interrupted.body.remainingRollNumbers?.length}`,
    });

    // 5. Resume interrupted batch (also inject 1 checksum mismatch & retry)
    const resumed = await jsonFetch<{
      status: string;
      resumed: boolean;
      skippedRollNumbers: string[];
      uploadedRollNumbers: string[];
      corruptionRejectedRollNumbers: string[];
    }>(`${simBase}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        hubCode: `HUB-R1-${tag}`,
        batchKey,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: ctx.seed,
        corruptAtIndex: 8,
        retryAfterCorruption: true,
      }),
    });

    checks.push({
      name: 'batch-resumed-and-checksum-verified',
      passed:
        resumed.status === 200 &&
        resumed.body.resumed &&
        resumed.body.skippedRollNumbers?.length === 6 &&
        resumed.body.uploadedRollNumbers?.length === 6 &&
        resumed.body.corruptionRejectedRollNumbers?.length === 1,
      detail: `skipped=${resumed.body.skippedRollNumbers?.length}, uploadedAfterResume=${resumed.body.uploadedRollNumbers?.length}, corruptRejected=${resumed.body.corruptionRejectedRollNumbers?.length}`,
    });

    // 6. Wait for background worker ingestion
    let batchStatus = { effectiveStatus: '', storedCount: 0, ingestedCount: 0 };
    for (let i = 0; i < 60; i += 1) {
      const poll = await jsonFetch<typeof batchStatus>(
        `${evalBase}/api/v1/evaluation/batches/${interrupted.body.batchId}`,
      );
      batchStatus = poll.body;
      if (batchStatus.ingestedCount === 12) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    checks.push({
      name: 'worker-ingested-and-s3-verified',
      passed: batchStatus.effectiveStatus === 'INGESTED' && batchStatus.ingestedCount === 12,
      detail: `effectiveStatus=${batchStatus.effectiveStatus}, ingested=${batchStatus.ingestedCount}/12`,
    });

    // 7. Submit duplicate batch from second hub
    const dup = await jsonFetch<{
      duplicateOfBatchId: string | null;
      deduplicatedRollNumbers: string[];
      batchStatus: { storedCount: number; deduplicatedCount: number };
    }>(`${simBase}/simulators/scanning-hub/upload-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': ctx.correlationId },
      body: JSON.stringify({
        hubCode: `HUB-R2-${tag}`,
        batchKey: `${batchKey}-DUP`,
        centreCode,
        shiftCode: 'SHIFT_1',
        rollNumbers,
        seed: ctx.seed,
      }),
    });

    const sheets = await jsonFetch<{
      count: number;
      items: Array<{ ingestionStatus: string; duplicateUploadCount: number }>;
    }>(`${evalBase}/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(centreCode)}&limit=50`);

    checks.push({
      name: 'duplicate-batch-safely-deduplicated',
      passed:
        dup.status === 200 &&
        dup.body.duplicateOfBatchId === interrupted.body.batchId &&
        dup.body.deduplicatedRollNumbers?.length === 12 &&
        sheets.body.count === 12 &&
        sheets.body.items.every((s) => s.ingestionStatus === 'INGESTED' && s.duplicateUploadCount >= 1),
      detail: `dupOf=${dup.body.duplicateOfBatchId}, deduped=${dup.body.deduplicatedRollNumbers?.length}, finalSheets=${sheets.body.count}`,
    });

    return {
      scenario: 'scenario-7',
      seed: ctx.seed,
      passed: checks.every((c) => c.passed),
      checks,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    checks.push({
      name: 'unexpected-error',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
    return {
      scenario: 'scenario-7',
      seed: ctx.seed,
      passed: false,
      checks,
      durationMs: Date.now() - startedAt,
    };
  }
}
