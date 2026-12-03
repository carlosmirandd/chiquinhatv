import { describe, expect, it } from 'vitest';
import {
  apiError,
  corsHeaders,
  decideCors,
  foreignBrowserRequest,
  isOriginAllowed,
  normalizeOrigin,
  parseAllowedOrigins,
  preflightHeaders,
  readTextLimited,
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

describe('foreignBrowserRequest (requests without Origin)', () => {
  const self = 'https://chiquinhatv.example.workers.dev';
  const check = (headers: Record<string, string>) => foreignBrowserRequest(new Headers(headers), self, rules);

  it('refuses what another site makes a browser load: images, scripts, no-cors fetches, frames, links', () => {
    expect(
      check({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' }),
    ).toBe(true);
    expect(check({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' })).toBe(true);
    expect(check({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors' })).toBe(true);
  });

  it('accepts curl and servers, the address bar and same-origin pages', () => {
    expect(check({})).toBe(false);
    expect(check({ 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' })).toBe(false);
    expect(check({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' })).toBe(false);
  });

  it('falls back to Referer for browsers that do not send Sec-Fetch-*', () => {
    expect(check({ Referer: 'https://evil.example/page' })).toBe(true);
    expect(check({ Referer: 'https://carlosmirandd.github.io/chiquinhatv/' })).toBe(false);
    expect(check({ Referer: `${self}/` })).toBe(false);
    expect(check({ Referer: 'not a url' })).toBe(false);
  });
});

describe('readTextLimited', () => {
  const stream = (chunks: Uint8Array[], pulled: { count: number }) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (!next) return controller.close();
        pulled.count += next.byteLength;
        controller.enqueue(next);
      },
    });

  it('reads a small body as UTF-8', async () => {
    const pulled = { count: 0 };
    const bytes = new TextEncoder().encode('{"note":"olá"}');
    expect(await readTextLimited(stream([bytes.slice(0, 5), bytes.slice(5)], pulled), 4096)).toBe(
      '{"note":"olá"}',
    );
    expect(await readTextLimited(null, 4096)).toBe('');
  });

  it('stops reading as soon as the body is too large, without buffering the rest', async () => {
    const pulled = { count: 0 };
    const chunks = Array.from({ length: 1000 }, () => new Uint8Array(1024));
    expect(await readTextLimited(stream(chunks, pulled), 4096)).toBeNull();
    expect(pulled.count).toBeLessThanOrEqual(8 * 1024);
  });

  it('counts bytes, not characters', async () => {
    const pulled = { count: 0 };
    const text = 'é'.repeat(3000); // 3,000 characters, 6,000 bytes
    expect(await readTextLimited(stream([new TextEncoder().encode(text)], pulled), 4096)).toBeNull();
  });
});
