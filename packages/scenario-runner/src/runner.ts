export function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ScenarioContext {
  seed: number;
  rand: () => number;
  correlationId: string;
  testControlToken: string;
  endpoints: {
    application: string;
    examination: string;
    evaluation: string;
    result: string;
    notification: string;
    simulators: string;
  };
}

export interface ScenarioResult {
  scenario: string;
  seed: number;
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
  durationMs: number;
}

export type ScenarioFn = (ctx: ScenarioContext) => Promise<ScenarioResult>;
