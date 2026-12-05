import { describe, expect, it } from 'vitest';

const SERVICES = [
  { name: 'application-service', url: 'http://localhost:4001' },
  { name: 'examination-service', url: 'http://localhost:4002' },
  { name: 'evaluation-service', url: 'http://localhost:4003' },
  { name: 'result-service', url: 'http://localhost:4004' },
  { name: 'notification-service', url: 'http://localhost:4005' },
  { name: 'simulators', url: 'http://localhost:4010' },
];

const TOKEN = process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me';

describe('ParikshaHub live container connectivity', () => {
  it('verifies all services and simulators report /ready 200', async () => {
    for (const svc of SERVICES) {
      const res = await fetch(`${svc.url}/ready`, {
        headers: { 'x-correlation-id': `conn-test-${svc.name}` },
      });
      expect(res.status, `${svc.name} /ready status`).toBe(200);
      const body = (await res.json()) as { status: string; checks: Array<{ name: string; ok: boolean }> };
      expect(body.status, `${svc.name} readiness`).toBe('ready');
      for (const check of body.checks) {
        expect(check.ok, `${svc.name} check ${check.name}`).toBe(true);
      }
    }
  });

  it('verifies web gateway routes to backend services and virtual clock syncs across services via Redis', async () => {
    const webRes = await fetch('http://localhost:8080/api/v1/results/info');
    expect(webRes.status).toBe(200);
    const webBody = (await webRes.json()) as { service: string };
    expect(webBody.service).toBe('result-service');

    const targetIso = '2026-12-06T12:00:00.000Z';
    const setRes = await fetch('http://localhost:4001/internal/clock/set', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-control-token': TOKEN,
      },
      body: JSON.stringify({ now: targetIso }),
    });
    expect(setRes.status).toBe(200);

    const readRes = await fetch('http://localhost:4004/internal/clock', {
      headers: { 'x-test-control-token': TOKEN },
    });
    expect(readRes.status).toBe(200);
    const readBody = (await readRes.json()) as { now: string };
    expect(readBody.now).toBe(targetIso);

    await fetch('http://localhost:4001/internal/clock/reset', {
      method: 'POST',
      headers: { 'x-test-control-token': TOKEN },
    });
  });
});
