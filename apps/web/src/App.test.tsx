import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('@parikshahub/web foundation', () => {
  it('exports App component', () => {
    expect(typeof App).toBe('function');
  });
});
