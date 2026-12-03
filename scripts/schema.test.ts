import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { channelFileSchema, programSchema, sourceSchema } from './schema';

const issues = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  (result.error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`);

describe('sourceSchema', () => {
  it('accepts video and live sources with an 11-char video id and playlists with a playlist id', () => {
    expect(sourceSchema.safeParse({ type: 'video', id: 'dQw4w9WgXcQ' }).success).toBe(true);
    expect(sourceSchema.safeParse({ type: 'live', id: 'jfKfPfyJRdk', title: 'lofi' }).success).toBe(true);
    expect(sourceSchema.safeParse({ type: 'playlist', id: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' }).success).toBe(true);
    expect(sourceSchema.safeParse({ type: 'playlist', id: 'OLAK5uy_kxyz0123456789abcdefABCDEFGHIJKL' }).success).toBe(true);
  });

  it('rejects a pasted URL fragment or a playlist id used as a video', () => {
    expect(issues(sourceSchema.safeParse({ type: 'video', id: 'dQw4w9WgXcQ&t=1' }))).toEqual([
      'id: expected an 11-char YouTube video id',
    ]);
    expect(issues(sourceSchema.safeParse({ type: 'live', id: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' }))).toEqual([
      'id: expected an 11-char YouTube video id',
    ]);
    expect(issues(sourceSchema.safeParse({ type: 'playlist', id: 'PL/abc def' }))).toEqual([
      'id: expected a YouTube playlist id (12 to 64 letters, digits, - or _)',
    ]);
    expect(sourceSchema.safeParse({ type: 'playlist', id: 'dQw4w9WgXcQ' }).success).toBe(false);
  });
});

describe('programSchema filter', () => {
  it('accepts no limit (0) or a maximum at least as large as the minimum', () => {
    expect(programSchema.safeParse({ title: 'P', filter: { minSeconds: 600 } }).success).toBe(true);
    expect(programSchema.safeParse({ title: 'P', filter: { minSeconds: 600, maxSeconds: 600 } }).success).toBe(true);
    expect(programSchema.safeParse({ title: 'P', filter: { maxSeconds: 300 } }).success).toBe(true);
  });

  it('rejects a maximum below the minimum (it would drop every video)', () => {
    expect(issues(programSchema.safeParse({ title: 'P', filter: { minSeconds: 600, maxSeconds: 300 } }))).toEqual([
      'filter.maxSeconds: maxSeconds must be 0 (no limit) or at least minSeconds',
    ]);
  });
});

describe('the curated channels', () => {
  it('all pass the schema', () => {
    const dir = new URL('../data/channels/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const result = channelFileSchema.safeParse(JSON.parse(readFileSync(new URL(file, dir), 'utf8')));
      expect(issues(result), file).toEqual([]);
    }
  });
});
