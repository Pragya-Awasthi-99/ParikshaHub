import type { ScenarioContext, ScenarioResult } from '../runner';

export async function runSmokeScenario(ctx: ScenarioContext): Promise<ScenarioResult> {
  const startedAt = Date.now();
  const checks: ScenarioResult['checks'] = [];

  const serviceEntries = [
    ['application-service', ctx.endpoints.application],
    ['examination-service', ctx.endpoints.examination],
    ['evaluation-service', ctx.endpoints.evaluation],
    ['result-service', ctx.endpoints.result],
    ['notification-service', ctx.endpoints.notification],
    ['simulators', ctx.endpoints.simulators],
  ] as const;

  for (const [name, baseUrl] of serviceEntries) {
    try {
      const res = await fetch(`${baseUrl}/ready`, {
        headers: { 'x-correlation-id': ctx.correlationId },
      });
      const body = (await res.json()) as { status?: string };
      const ok = res.status === 200 && body.status === 'ready';
      checks.push({
        name: `${name}:ready`,
        passed: ok,
        detail: `HTTP ${res.status} (${body.status ?? 'unknown'})`,
      });
    } catch (err) {
      checks.push({
        name: `${name}:ready`,
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Verify authorized virtual clock control on application-service
  try {
    const res = await fetch(`${ctx.endpoints.application}/internal/clock`, {
      headers: {
        'x-correlation-id': ctx.correlationId,
        'x-test-control-token': ctx.testControlToken,
      },
    });
    const ok = res.status === 200;
    checks.push({
      name: 'virtual-clock:authorized-access',
      passed: ok,
      detail: `HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({
      name: 'virtual-clock:authorized-access',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // Verify unauthenticated fault-injection control is blocked
  try {
    const res = await fetch(`${ctx.endpoints.simulators}/internal/faults`);
    const ok = res.status === 401 || res.status === 403;
    checks.push({
      name: 'simulators:unauth-faults-blocked',
      passed: ok,
      detail: `HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({
      name: 'simulators:unauth-faults-blocked',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    scenario: 'smoke',
    seed: ctx.seed,
    passed: checks.every((c) => c.passed),
    checks,
    durationMs: Date.now() - startedAt,
  };
}
