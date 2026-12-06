import { execSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  buildTestGridPng,
  type Choice,
  jsonFetch,
  loginStaff,
  type Opt,
  seedIsolatedAllocatedCohort,
  sha256Hex,
} from '../../packages/scenario-runner/src/scenarios/eval-helpers';

const EVAL_CONTAINER = process.env.EVAL_SERVICE_CONTAINER ?? 'pariskhahub-evaluation-service-1';
const RESULT_CONTAINER = process.env.RESULT_SERVICE_CONTAINER ?? 'pariskhahub-result-service-1';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

async function runConcurrencyStage(params: {
  concurrency: number;
  durationMs: number;
  url: string;
  headers: Record<string, string>;
}) {
  const latencies: number[] = [];
  let errors = 0;
  const stopAt = Date.now() + params.durationMs;

  const workers = Array.from({ length: params.concurrency }, async () => {
    while (Date.now() < stopAt) {
      const t0 = performance.now();
      try {
        const res = await fetch(params.url, { headers: params.headers });
        await res.arrayBuffer();
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        if (!res.ok) errors += 1;
      } catch {
        errors += 1;
      }
    }
  });

  const wallStart = Date.now();
  await Promise.all(workers);
  const wallSec = Math.max(0.001, (Date.now() - wallStart) / 1000);
  latencies.sort((a, b) => a - b);
  return {
    concurrency: params.concurrency,
    requests: latencies.length,
    rps: Number((latencies.length / wallSec).toFixed(1)),
    errorRatePct: Number(((errors / Math.max(1, latencies.length)) * 100).toFixed(3)),
    p50Ms: Number(percentile(latencies, 50).toFixed(2)),
    p95Ms: Number(percentile(latencies, 95).toFixed(2)),
    p99Ms: Number(percentile(latencies, 99).toFixed(2)),
    maxMs: Number((latencies[latencies.length - 1] ?? 0).toFixed(2)),
  };
}

describe('Load & Outage Benchmark: Result Read-Model Lookups with Evaluation Service Stopped', () => {
  it(
    'maintains 100% read availability and measures throughput/latency/resources across concurrency stages while evaluation-service is stopped',
    { timeout: 120_000 },
    async () => {
      const appUrl = process.env.APPLICATION_URL ?? 'http://localhost:4001';
      const evalUrl = process.env.EVALUATION_URL ?? 'http://localhost:4003';
      const resultUrl = process.env.RESULT_URL ?? 'http://localhost:4004';
      const token = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';
      const evalToken = await loginStaff(appUrl, 'evaluator@parikshahub.test', 'Evaluator@2026');
      const staffHeaders = {
        'content-type': 'application/json',
        authorization: `Bearer ${evalToken}`,
      };
      const tag = `LD${Date.now().toString(36).slice(-4).toUpperCase()}`;
      const scope = `LOAD-${tag}`;

      const cohort = await seedIsolatedAllocatedCohort({
        appUrl,
        examUrl: process.env.EXAMINATION_URL ?? 'http://localhost:4002',
        testControlToken: token,
        correlationId: `load-${tag}`,
        tag,
        countPerShift: 2,
        shifts: ['SHIFT_1'],
      });
      const batch = await jsonFetch<{ session: { id: string } }>(
        `${evalUrl}/api/v1/evaluation/batches/init`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            hubCode: `HUB-${tag}`,
            batchKey: `BATCH-${tag}`,
            examScope: scope,
            centreCode: cohort.allocated[0]!.centreCode,
            shiftCode: 'SHIFT_1',
            expectedCount: 2,
          }),
        },
      );
      const png = buildTestGridPng([...Array<Choice>(120).fill('A'), ...Array<Choice>(30).fill('BLANK')]);
      for (let i = 0; i < 2; i += 1) {
        await jsonFetch(`${evalUrl}/api/v1/evaluation/batches/${batch.body.session.id}/sheets`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            rollNumber: cohort.allocated[i]!.rollNumber,
            sequenceNo: i + 1,
            imageSha256: sha256Hex(png),
            imageBase64: png.toString('base64'),
          }),
        });
      }
      await jsonFetch(`${evalUrl}/api/v1/evaluation/batches/${batch.body.session.id}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      });

      const ingDeadline = Date.now() + 15_000;
      while (Date.now() < ingDeadline) {
        const ov = await jsonFetch<{ ingestedSheets: number }>(
          `${evalUrl}/api/v1/evaluation/overview?scope=${encodeURIComponent(scope)}`,
          { headers: staffHeaders },
        );
        if (ov.body.ingestedSheets === 2) break;
        await new Promise((r) => setTimeout(r, 150));
      }

      await jsonFetch(`${evalUrl}/api/v1/evaluation/answer-keys`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          scope,
          shiftCode: 'SHIFT_1',
          stage: 'PROVISIONAL',
          questions: Array.from({ length: 150 }, (_, idx) => ({
            questionNo: idx + 1,
            correctOptions: ['A'] as Opt[],
            isDropped: false,
          })),
        }),
      });
      await new Promise((r) => setTimeout(r, 600));
      await jsonFetch(`${evalUrl}/api/v1/evaluation/answer-keys/revise`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          scope,
          shiftCode: 'SHIFT_1',
          revisionReason: 'Load benchmark final publish',
          changes: [{ questionNo: 150, isDropped: true }],
        }),
      });

      const stageDeadline = Date.now() + 20_000;
      while (Date.now() < stageDeadline) {
        const pubs = await jsonFetch<{ items: Array<{ stage: string }> }>(
          `${resultUrl}/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
          { headers: staffHeaders },
        );
        if (pubs.body.items?.some((p) => p.stage === 'REVISED')) break;
        await new Promise((r) => setTimeout(r, 200));
      }

      const pubRes = await jsonFetch<{ status: string }>(
        `${resultUrl}/api/v1/results/publications/publish`,
        {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({ scope, expectedCohortCount: 2 }),
        },
      );
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.status).toBe('PUBLISHED');

      // Stop evaluation-service to prove result-service + Redis serve independently under load
      execSync(`docker stop ${EVAL_CONTAINER}`, { stdio: 'pipe' });
      try {
        const sampleRoll = cohort.allocated[0]!.rollNumber;
        const targetUrl = `${resultUrl}/api/v1/results/by-roll/${encodeURIComponent(sampleRoll)}`;

        // Warm cache once
        const warm = await fetch(targetUrl, { headers: { authorization: `Bearer ${evalToken}` } });
        expect(warm.status).toBe(200);

        const stages = [];
        for (const c of [20, 60, 120, 240]) {
          stages.push(
            await runConcurrencyStage({
              concurrency: c,
              durationMs: 4000,
              url: targetUrl,
              headers: { authorization: `Bearer ${evalToken}` },
            }),
          );
        }

        const statsOut = execSync(
          `docker stats --no-stream --format "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}" ${RESULT_CONTAINER} pariskhahub-redis-1 pariskhahub-postgres-1`,
          { encoding: 'utf8' },
        );

        console.log('[LOAD BENCHMARK EVALUATION STOPPED] Stages:', JSON.stringify(stages, null, 2));
        console.log('[LOAD BENCHMARK CONTAINER STATS]\n' + statsOut.trim());

        expect(stages[0]!.p95Ms).toBeLessThan(250);
        for (const s of stages) {
          expect(s.errorRatePct).toBe(0);
          expect(s.requests).toBeGreaterThan(50);
        }
      } finally {
        execSync(`docker start ${EVAL_CONTAINER}`, { stdio: 'pipe' });
      }
    },
  );
});
