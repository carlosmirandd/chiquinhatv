import { describe, expect, it } from 'vitest';
import {
  apiError,
  corsHeaders,
  decideCors,
  isOriginAllowed,
  normalizeOrigin,
  parseAllowedOrigins,
  preflightHeaders,
  withHeaders,
} from './http';

const rules = parseAllowedOrigins(
  'https://carlosmirandd.github.io, http://localhost:*,https://*.chiquinhatv.pages.dev',
);

describe('parseAllowedOrigins', () => {
  it('normalizes exact origins and ignores junk', () => {
    expect(parseAllowedOrigins('https://Example.COM/, ,ftp://x.y, nonsense, https://a.b:443')).toEqual([
      { kind: 'exact', origin: 'https://example.com' },
      { kind: 'exact', origin: 'https://a.b' },
    ]);
  });

  it('rejects wildcards outside the leftmost label', () => {
    expect(parseAllowedOrigins('https://example.*, https://ex*ample.com, https://a.*.com')).toEqual([]);
  });

  it('is empty when unset', () => expect(parseAllowedOrigins(undefined)).toEqual([]));
});

describe('CORS decisions', () => {
  it('allows a listed origin and reflects it', () => {
    expect(decideCors('https://carlosmirandd.github.io', rules)).toEqual({
      kind: 'allow',
      origin: 'https://carlosmirandd.github.io',
    });
  });

  it('matches case-insensitively and ignores a default port', () => {
    expect(decideCors('HTTPS://CarlosMirandd.GitHub.io:443', rules)).toEqual({
      kind: 'allow',
      origin: 'https://carlosmirandd.github.io',
    });
  });

  it('accepts any port with a port wildcard, but not another scheme or host', () => {
    expect(isOriginAllowed('http://localhost:5173', rules)).toBe(true);
    expect(isOriginAllowed('http://localhost', rules)).toBe(true);
    expect(isOriginAllowed('https://localhost:5173', rules)).toBe(false);
    expect(isOriginAllowed('http://localhost.evil.example:5173', rules)).toBe(false);
  });

  it('accepts subdomains with a subdomain wildcard, never the bare or a lookalike domain', () => {
    expect(isOriginAllowed('https://preview-12.chiquinhatv.pages.dev', rules)).toBe(true);
    expect(isOriginAllowed('https://a.b.chiquinhatv.pages.dev', rules)).toBe(true);
    expect(isOriginAllowed('https://chiquinhatv.pages.dev', rules)).toBe(false);
    expect(isOriginAllowed('https://evilchiquinhatv.pages.dev', rules)).toBe(false);
    expect(isOriginAllowed('https://x.chiquinhatv.pages.dev.evil.example', rules)).toBe(false);
  });

  it('denies other origins, including a path-prefix trick and "null"', () => {
    expect(decideCors('https://evil.example', rules)).toEqual({ kind: 'deny' });
    expect(decideCors('https://carlosmirandd.github.io.evil.example', rules)).toEqual({ kind: 'deny' });
    expect(decideCors('null', rules)).toEqual({ kind: 'deny' });
  });

  it('treats a request without Origin as non-CORS', () => {
    expect(decideCors(null, rules)).toEqual({ kind: 'none' });
    expect(decideCors('', rules)).toEqual({ kind: 'none' });
  });

  it('denies every browser origin when nothing is configured', () => {
    expect(decideCors('https://carlosmirandd.github.io', [])).toEqual({ kind: 'deny' });
  });

  it('allows everyone with "*"', () => {
    expect(decideCors('https://anything.example', parseAllowedOrigins('*'))).toEqual({
      kind: 'allow',
      origin: 'https://anything.example',
    });
  });

  it('normalizeOrigin rejects non-http schemes', () => {
    expect(normalizeOrigin('chrome-extension://abc')).toBeNull();
    expect(normalizeOrigin('file:///tmp/x.html')).toBeNull();
  });
});

describe('CORS headers', () => {
  it('only adds headers for an allowed origin', () => {
    expect(corsHeaders({ kind: 'none' })).toEqual({});
    expect(corsHeaders({ kind: 'deny' })).toEqual({});
    expect(corsHeaders({ kind: 'allow', origin: 'https://a.b' })).toMatchObject({
      'Access-Control-Allow-Origin': 'https://a.b',
      Vary: 'Origin',
    });
  });

  it('describes methods and headers on preflight', () => {
    expect(preflightHeaders(['POST'])).toMatchObject({
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Allow: 'POST, OPTIONS',
    });
  });

  it('merges Vary instead of overwriting it', () => {
    const res = withHeaders(new Response('x', { headers: { Vary: 'Accept-Encoding' } }), {
      Vary: 'Origin',
      'X-A': '1',
    });
    expect(res.headers.get('Vary')).toBe('Accept-Encoding, Origin');
    expect(res.headers.get('X-A')).toBe('1');
  });
});

describe('apiError', () => {
  it('is a JSON {error} body that is never cached', async () => {
    const res = apiError('rate-limited', 429, { 'Retry-After': '30' });
    expect(res.status).toBe(429);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('30');
    expect(await res.json()).toEqual({ error: 'rate-limited' });
  });
});
