import { describe, expect, it } from 'vitest';
import { errorFor } from './resolver';

describe('errorFor (Worker status → message)', () => {
  it('maps the Worker contract errors', () => {
    expect(errorFor(404).code).toBe('not-found');
    expect(errorFor(400).code).toBe('not-found');
    expect(errorFor(403).code).toBe('private');
    expect(errorFor(429).code).toBe('quota'); // rate-limited
    expect(errorFor(503).code).toBe('quota'); // quota-exceeded
    expect(errorFor(501).code).toBe('service'); // youtube-not-configured
    expect(errorFor(500).code).toBe('service');
    expect(errorFor(502).code).toBe('service');
  });
});
