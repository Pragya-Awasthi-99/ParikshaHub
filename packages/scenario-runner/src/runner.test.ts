import { describe, expect, it } from 'vitest';
import { createSeededPrng } from './runner';

describe('@parikshahub/scenario-runner', () => {
  it('produces deterministic random sequences from the same seed', () => {
    const a = createSeededPrng(12345);
    const b = createSeededPrng(12345);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
