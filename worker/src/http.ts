/**
 * HTTP plumbing: CORS decisions (pure, unit-tested) and JSON responses.
 *
 * CORS policy:
 * - a request without `Origin` (curl, server-to-server) is served without CORS headers;
 * - an allowed `Origin` gets `Access-Control-Allow-Origin: <origin>` + `Vary: Origin`;
 * - any other `Origin` is refused with 403 before the Worker spends YouTube quota or GitHub calls on it;
 * - browsers leave `Origin` out of `<img>`/`<script>`/no-cors GETs and of navigations, so on the routes that spend
 *   quota a request without `Origin` that another site started (`foreignBrowserRequest`) is refused too.
 *
 * `ALLOWED_ORIGINS` is a comma-separated list of exact origins (`https://example.github.io`), port wildcards
 * (`http://localhost:*`), leftmost-subdomain wildcards (`https://*.example.pages.dev`) or `*` (everyone).
 */

export type OriginRule =
  { kind: 'any' } | { kind: 'exact'; origin: string } | { kind: 'pattern'; re: RegExp };

export type CorsDecision =
  /** No `Origin` header: not a cross-origin browser request. */
  { kind: 'none' } | { kind: 'allow'; origin: string } | { kind: 'deny' };

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `new URL(x).origin` (lowercase scheme/host, default port dropped), or null for anything that is not http(s). */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function patternToRegExp(pattern: string): RegExp | null {
  const m = /^(https?):\/\/([^/:]+)(?::(\d{1,5}|\*))?\/?$/i.exec(pattern);
  if (!m) return null;
  const [, scheme = '', host = '', port] = m;
  const labels = host.toLowerCase().split('.');
  // Only a whole leftmost label may be a wildcard (`*.example.com`), never `ex*mple.com` or `example.*`.
  if (labels.slice(1).includes('*') || labels.some((l) => l !== '*' && (!l || l.includes('*')))) return null;
  const hostRe = labels.map((l) => (l === '*' ? '[a-z0-9-]+(?:\\.[a-z0-9-]+)*' : escapeRe(l))).join('\\.');
  const portRe = port === '*' ? '(?::\\d{1,5})?' : port ? `:${port}` : '';
  return new RegExp(`^${scheme.toLowerCase()}://${hostRe}${portRe}$`);
}

export function parseAllowedOrigins(raw: string | undefined): OriginRule[] {
  const rules: OriginRule[] = [];
  for (const entry of (raw ?? '').split(/[,\s]+/)) {
    const value = entry.trim();
    if (!value) continue;
    if (value === '*') {
      rules.push({ kind: 'any' });
    } else if (value.includes('*')) {
      const re = patternToRegExp(value);
      if (re) rules.push({ kind: 'pattern', re });
    } else {
      const origin = normalizeOrigin(value);
      if (origin) rules.push({ kind: 'exact', origin });
    }
  }
  return rules;
}

export function isOriginAllowed(origin: string, rules: readonly OriginRule[]): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return rules.some((rule) =>
    rule.kind === 'any'
      ? true
      : rule.kind === 'exact'
        ? rule.origin === normalized
        : rule.re.test(normalized),
  );
}

export function decideCors(originHeader: string | null, rules: readonly OriginRule[]): CorsDecision {
  if (originHeader === null || originHeader === '') return { kind: 'none' };
  const origin = normalizeOrigin(originHeader);
  return origin && isOriginAllowed(origin, rules) ? { kind: 'allow', origin } : { kind: 'deny' };
}

/**
 * True for a request without `Origin` that a browser made on behalf of ANOTHER site: an `<img>`, `<script>`,
 * `<link>` or no-cors `fetch` subresource, or a navigation (link, frame, form GET) from another site. Such requests
 * cannot read the answer, but each one would still spend YouTube quota from the visitor's own IP.
 *
 * Browsers send `Sec-Fetch-Site` (Chrome 76+, Firefox 90+, Safari 16.4+): `cross-site` and `same-site` mean another
 * site; `same-origin` (the Worker's own pages) and `none` (typed in the address bar) are fine. Without it (older
 * browsers), a `Referer` from an origin that is neither the Worker nor an allowed origin counts as another site.
 * curl and servers send neither header and are served as before.
 */
export function foreignBrowserRequest(
  headers: Headers,
  selfOrigin: string,
  rules: readonly OriginRule[],
): boolean {
  const site = headers.get('Sec-Fetch-Site')?.trim().toLowerCase();
  if (site) return site === 'cross-site' || site === 'same-site';
  const referer = headers.get('Referer');
  const from = referer ? normalizeOrigin(referer) : null;
  return !!from && from !== normalizeOrigin(selfOrigin) && !isOriginAllowed(from, rules);
}

/**
 * Reads a request body as UTF-8 text, giving up (null) as soon as it passes `maxBytes`: a chunked upload without
 * `Content-Length` is never buffered beyond the limit. `null` body = empty text.
 */
export async function readTextLimited(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string | null> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Headers added to every response for an allowed origin. */
export function corsHeaders(decision: CorsDecision): Record<string, string> {
  if (decision.kind !== 'allow') return {};
  return {
    'Access-Control-Allow-Origin': decision.origin,
    'Access-Control-Expose-Headers': 'Retry-After, X-Cache',
    Vary: 'Origin',
  };
}

/** Headers of a preflight (`OPTIONS`) answer, on top of `corsHeaders`. */
export function preflightHeaders(methods: readonly string[]): Record<string, string> {
  return {
    'Access-Control-Allow-Methods': [...methods, 'OPTIONS'].join(', '),
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Allow: [...methods, 'OPTIONS'].join(', '),
  };
}

const BASE_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, 'Cache-Control': 'no-store', ...headers },
  });
}

/** Errors are always `{"error": "<code>"}` (codes are documented in worker/README.md). */
export function apiError(code: string, status: number, headers: Record<string, string> = {}): Response {
  return json({ error: code }, status, headers);
}

/** Copy of `response` with extra headers (responses from `fetch`/cache are immutable). */
export function withHeaders(response: Response, headers: Record<string, string>): Response {
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'vary' && out.headers.has('Vary')) out.headers.append('Vary', v);
    else out.headers.set(k, v);
  }
  return out;
}
