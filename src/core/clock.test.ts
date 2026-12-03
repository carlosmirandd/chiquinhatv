import { describe, expect, it } from 'vitest';
import { bestOffset, sampleOffset } from './clock';

describe('clock offset', () => {
  it('centres the server time in the round trip', () => {
    // Local clock 10 s behind: request at 1000, reply at 1200, server said 11100 (sent mid-way).
    const s = sampleOffset(1000, 1200, 11_100);
    expect(s.rtt).toBe(200);
    expect(s.offset).toBe(10_000);
  });

  it('prefers the sample with the lowest round-trip time', () => {
    expect(
      bestOffset([
        { offset: 500, rtt: 900 },
        { offset: 120, rtt: 40 },
        { offset: 300, rtt: 200 },
      ]),
    ).toBe(120);
    expect(bestOffset([])).toBe(0);
  });
});
