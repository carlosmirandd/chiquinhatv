/**
 * ChiquinhaTV Worker — the only place that holds API keys.
 *
 *   GET  /          health: {ok, version, features}
 *   GET  /time      shared clock: {now} (never cached)
 *   GET  /resolve   ?url=<YouTube video/playlist URL, id or @handle> → playlist/video with availability (cached 6 h)
 *   GET  /videos    ?ids=a,b,c (≤ 50) → availability of each video (cached 6 h)
 *   POST /report    {channelId, programId?, videoId?, kind, note?} → GitHub issue (or comment), 204
 *   cron (Mon 09:00 UTC) re-checks the published grade and keeps the "Vídeos indisponíveis na grade" issue in sync.
 *
 * It is not an open YouTube proxy: inputs are validated, every route is rate limited per IP, only the origins in
 * ALLOWED_ORIGINS may call it from a browser, and answers are cached to spend as little quota as possible.
 */
import { ApiFailure, lookupVideos, parseIdList, refCacheKey, resolveRef } from './api';
import { JsonCache, MemoryCache } from './cache';
import { GitHubClient, USER_AGENT, isValidRepo } from './github';
import { parseGrade, reportContext, type GradeData } from './grade';
import {
  apiError,
  corsHeaders,
  decideCors,
  json,
  parseAllowedOrigins,
  preflightHeaders,
  withHeaders,
  type CorsDecision,
  type OriginRule,
} from './http';
import {
  HOUR_MS,
  MemoryRateLimiter,
  POLICIES,
  REPORTS_PER_HOUR,
  clientKey,
  secondsToWindowEnd,
  windowIndex,
  type RateDecision,
} from './rateLimit';
import {
  REPORT_LABEL,
  REPORT_MAX_BYTES,
  buildReportComment,
  buildReportIssue,
  parseReport,
  reportKey,
  reportMarker,
} from './report';
import { revalidateGrade } from './revalidate';
import { YouTubeApiError, YouTubeClient, parseYouTubeInput } from './youtube';

export interface Env {
  /** Secret: YouTube Data API v3 key (`wrangler secret put YOUTUBE_API_KEY`). */
  YOUTUBE_API_KEY?: string;
  /** Secret: fine-grained token for GITHUB_REPO with "Issues: read and write" only. */
  GITHUB_TOKEN?: string;
  /** Comma-separated origins allowed to call the API from a browser. */
  ALLOWED_ORIGINS?: string;
  /** `owner/name` of the repository that receives reports and the revalidation issue. */
  GITHUB_REPO?: string;
  /** Published grade.json, re-checked by the weekly cron and used to describe reports. */
  GRADE_URL?: string;
  /** ISO 3166-1 alpha-2 region the videos must play in (default BR). */
  REGION?: string;
  /** Optional Rate Limiting bindings (wrangler.toml `[[ratelimits]]`); in-memory buckets are used without them. */
  API_LIMITER?: RateLimit;
  YOUTUBE_LIMITER?: RateLimit;
  REPORT_LIMITER?: RateLimit;
}

export const VERSION = '1.0.0';
/** /resolve and /videos answers stay in the edge cache for 6 h; browsers may keep them for 10 min. */
const API_CACHE_TTL = 6 * 3600;
const BROWSER_CACHE = 'private, max-age=600';
/** Grade used to describe reports (the cron always downloads a fresh copy). */
const GRADE_CACHE_TTL = 3600;
/** After a quotaExceeded answer, stop calling YouTube for a while instead of failing every request upstream. */
const QUOTA_BACKOFF_MS = 30 * 60_000;

// Per-isolate state (best effort by design: isolates come and go).
const memoryCache = new MemoryCache<unknown>(300);
const limiters = {
  api: new MemoryRateLimiter(POLICIES.api),
  youtube: new MemoryRateLimiter(POLICIES.youtube),
  report: new MemoryRateLimiter(POLICIES.report),
};
let quotaBlockedUntil = 0;
let originRules: { raw: string | undefined; rules: OriginRule[] } | null = null;

function log(event: string, data: Record<string, unknown> = {}): void {
  // Structured logs for `wrangler tail` / Workers Logs. Never log IPs, keys, tokens or report notes.
  console.log(JSON.stringify({ event, ...data }));
}

function rulesFor(env: Env): OriginRule[] {
  if (!originRules || originRules.raw !== env.ALLOWED_ORIGINS) {
    originRules = { raw: env.ALLOWED_ORIGINS, rules: parseAllowedOrigins(env.ALLOWED_ORIGINS) };
  }
  return originRules.rules;
}

const regionOf = (env: Env): string =>
  /^[A-Za-z]{2}$/.test(env.REGION ?? '') ? env.REGION!.toUpperCase() : 'BR';
const reportsConfigured = (env: Env): boolean => !!env.GITHUB_TOKEN && isValidRepo(env.GITHUB_REPO);

/** Edge cache handle (`caches.default` is a no-op on workers.dev, see cache.ts). */
function edgeCache(): Cache | null {
  try {
    return typeof caches !== 'undefined' ? caches.default : null;
  } catch {
    return null;
  }
}

interface RequestContext {
  request: Request;
  url: URL;
  env: Env;
  ctx: ExecutionContext;
  cache: JsonCache;
  /** Salted hash of the client IP for one rate-limit scope. */
  key(scope: string): Promise<string>;
}

async function rateLimit(
  binding: RateLimit | undefined,
  memory: MemoryRateLimiter,
  key: string,
): Promise<RateDecision> {
  if (binding) {
    try {
      const { success } = await binding.limit({ key });
      return success ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: 60 };
    } catch (error) {
      log('ratelimit-binding-error', { message: (error as Error).message });
    }
  }
  return memory.take(key);
}

const tooMany = (retryAfter: number): Response =>
  apiError('rate-limited', 429, { 'Retry-After': String(Math.max(1, Math.round(retryAfter))) });

// ---------------------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------------------

function handleHealth(rc: RequestContext): Response {
  return json({
    ok: true,
    version: VERSION,
    features: { resolve: !!rc.env.YOUTUBE_API_KEY, report: reportsConfigured(rc.env) },
  });
}

function handleTime(): Response {
  return json({ now: Date.now() }, 200, { 'Cache-Control': 'no-store, max-age=0' });
}

function youtubeClient(rc: RequestContext): YouTubeClient {
  return new YouTubeClient({ apiKey: rc.env.YOUTUBE_API_KEY ?? '' });
}

/** Shared flow of the two YouTube routes: cache → quota guard → per-IP quota limiter → YouTube → cache. */
async function cachedYouTube<T>(
  rc: RequestContext,
  route: string,
  cacheKey: string,
  produce: (youtube: YouTubeClient) => Promise<T>,
): Promise<Response> {
  if (!rc.env.YOUTUBE_API_KEY) return apiError('youtube-not-configured', 501);

  const cached = await rc.cache.get<T>(cacheKey);
  if (cached !== undefined) return json(cached, 200, { 'Cache-Control': BROWSER_CACHE, 'X-Cache': 'HIT' });

  if (Date.now() < quotaBlockedUntil) {
    return apiError('quota-exceeded', 503, {
      'Retry-After': String(Math.ceil((quotaBlockedUntil - Date.now()) / 1000)),
    });
  }
  const limit = await rateLimit(rc.env.YOUTUBE_LIMITER, limiters.youtube, await rc.key('youtube'));
  if (!limit.ok) return tooMany(limit.retryAfter);

  const youtube = youtubeClient(rc);
  try {
    const body = await produce(youtube);
    rc.ctx.waitUntil(rc.cache.put(cacheKey, body, API_CACHE_TTL));
    return json(body, 200, { 'Cache-Control': BROWSER_CACHE, 'X-Cache': 'MISS' });
  } catch (error) {
    if (error instanceof ApiFailure) return apiError(error.code, error.status);
    if (error instanceof YouTubeApiError) {
      log('youtube-error', { route, status: error.status, reason: error.reason });
      if (error.quotaExceeded) {
        quotaBlockedUntil = Date.now() + QUOTA_BACKOFF_MS;
        return apiError('quota-exceeded', 503, { 'Retry-After': String(QUOTA_BACKOFF_MS / 1000) });
      }
      return apiError('upstream-error', 502);
    }
    throw error;
  } finally {
    log('youtube-quota', { route, units: youtube.units, byEndpoint: youtube.unitsByEndpoint });
  }
}

function handleResolve(rc: RequestContext): Promise<Response> | Response {
  const input = rc.url.searchParams.get('url');
  if (!input || !input.trim()) return apiError('missing-url', 400);
  const parsed = parseYouTubeInput(input);
  if (!parsed.ok) return apiError(parsed.error, 400);
  const region = regionOf(rc.env);
  return cachedYouTube(rc, 'resolve', `resolve:v1:${region}:${refCacheKey(parsed.ref)}`, (youtube) =>
    resolveRef(youtube, parsed.ref, region),
  );
}

function handleVideos(rc: RequestContext): Promise<Response> | Response {
  const parsed = parseIdList(rc.url.searchParams.get('ids'));
  if (!parsed.ok) return apiError(parsed.error, 400);
  const region = regionOf(rc.env);
  const key = `videos:v1:${region}:${[...parsed.ids].sort().join(',')}`;
  return cachedYouTube(rc, 'videos', key, (youtube) => lookupVideos(youtube, parsed.ids, region));
}

/** grade.json from GRADE_URL (cached 1 h), or null when it is not configured or unreachable. */
async function loadGrade(env: Env, cache: JsonCache | null, fresh = false): Promise<GradeData | null> {
  if (!env.GRADE_URL) return null;
  const cacheKey = `grade:v1:${env.GRADE_URL}`;
  if (!fresh && cache) {
    const cached = await cache.get<GradeData>(cacheKey);
    if (cached) return cached;
  }
  try {
    const res = await fetch(env.GRADE_URL, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      ...(fresh ? { cache: 'no-store' as const } : {}),
    });
    if (!res.ok) {
      log('grade-fetch-failed', { status: res.status });
      return null;
    }
    const grade = parseGrade(await res.json());
    if (grade && cache) await cache.put(cacheKey, grade, GRADE_CACHE_TTL);
    return grade;
  } catch (error) {
    log('grade-fetch-failed', { message: (error as Error).message });
    return null;
  }
}

/**
 * Hard limit of REPORTS_PER_HOUR per IP: an in-memory token bucket (per isolate) plus a fixed-window counter in the
 * Cache API (shared by the isolates of a data center), plus the optional binding against bursts.
 */
async function allowReport(rc: RequestContext): Promise<RateDecision> {
  const key = await rc.key('report');
  const now = Date.now();
  if (rc.env.REPORT_LIMITER) {
    const { success } = await rc.env.REPORT_LIMITER.limit({ key }).catch(() => ({ success: true }));
    if (!success) return { ok: false, retryAfter: 60 };
  }
  const bucket = limiters.report.take(key, now);
  if (!bucket.ok) return bucket;
  const counterKey = `rl:report:${key}:${windowIndex(now, HOUR_MS)}`;
  const count = await rc.cache.getCount(counterKey);
  if (count >= REPORTS_PER_HOUR) return { ok: false, retryAfter: secondsToWindowEnd(now, HOUR_MS) };
  await rc.cache.put(counterKey, count + 1, secondsToWindowEnd(now, HOUR_MS));
  return { ok: true, retryAfter: 0 };
}

async function handleReport(rc: RequestContext): Promise<Response> {
  const { env, request } = rc;
  if (!reportsConfigured(env)) return apiError('reports-not-configured', 501);
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? ''))
    return apiError('unsupported-media-type', 415);
  if (Number(request.headers.get('Content-Length') ?? 0) > REPORT_MAX_BYTES)
    return apiError('payload-too-large', 413);

  const text = await request.text();
  if (text.length > REPORT_MAX_BYTES) return apiError('payload-too-large', 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return apiError('invalid-json', 400);
  }
  const parsed = parseReport(raw);
  if (!parsed.ok) return apiError(parsed.error, 400);
  const report = parsed.report;

  // Reports must be about a channel that exists in the published grade (when the grade can be read).
  const grade = await loadGrade(env, rc.cache);
  const context = grade ? reportContext(grade, report) : null;
  if (grade && !context) return apiError('unknown-channel', 422);

  const limit = await allowReport(rc);
  if (!limit.ok) return tooMany(limit.retryAfter);

  const github = new GitHubClient({ token: env.GITHUB_TOKEN ?? '', repo: env.GITHUB_REPO ?? '' });
  const now = new Date();
  try {
    const existing = await github.findOpenIssue(REPORT_LABEL, reportMarker(reportKey(report)));
    if (existing) {
      await github.comment(existing.number, buildReportComment(report, now));
      log('report', {
        kind: report.kind,
        channel: report.channelId,
        issue: existing.number,
        action: 'commented',
      });
    } else {
      const issue = await github.createIssue(buildReportIssue(report, context, now));
      log('report', { kind: report.kind, channel: report.channelId, issue: issue.number, action: 'created' });
    }
  } catch (error) {
    log('report-failed', { message: (error as Error).message });
    return apiError('report-failed', 502);
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

interface Route {
  methods: readonly string[];
  /** Rate limited with the general per-IP API policy (the health check is not). */
  limited: boolean;
  handle(rc: RequestContext): Response | Promise<Response>;
}

const ROUTES: Record<string, Route> = {
  '/': { methods: ['GET'], limited: false, handle: handleHealth },
  '/time': { methods: ['GET'], limited: true, handle: handleTime },
  '/resolve': { methods: ['GET'], limited: true, handle: handleResolve },
  '/videos': { methods: ['GET'], limited: true, handle: handleVideos },
  '/report': { methods: ['POST'], limited: true, handle: handleReport },
};

async function route(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  cors: CorsDecision,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const target = ROUTES[path];
  if (!target) return apiError('not-found', 404);
  if (cors.kind === 'deny') return apiError('origin-not-allowed', 403);
  if (request.method === 'OPTIONS')
    return new Response(null, { status: 204, headers: preflightHeaders(target.methods) });
  if (!target.methods.includes(request.method)) {
    return apiError('method-not-allowed', 405, { Allow: [...target.methods, 'OPTIONS'].join(', ') });
  }

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const salt = env.YOUTUBE_API_KEY || env.GITHUB_TOKEN || 'chiquinhatv';
  const rc: RequestContext = {
    request,
    url,
    env,
    ctx,
    cache: new JsonCache(url.origin, memoryCache, edgeCache()),
    key: (scope) => clientKey(ip, scope, salt),
  };

  if (target.limited) {
    const limit = await rateLimit(env.API_LIMITER, limiters.api, await rc.key('api'));
    if (!limit.ok) return tooMany(limit.retryAfter);
  }
  return target.handle(rc);
}

async function runRevalidation(env: Env, scheduledTime: number): Promise<void> {
  if (!env.GRADE_URL || !env.YOUTUBE_API_KEY) {
    log('revalidate-skipped', { gradeUrl: !!env.GRADE_URL, youtube: !!env.YOUTUBE_API_KEY });
    return;
  }
  const grade = await loadGrade(env, null, true);
  if (!grade) throw new Error('revalidation: could not download or parse GRADE_URL');
  const github = reportsConfigured(env)
    ? new GitHubClient({ token: env.GITHUB_TOKEN ?? '', repo: env.GITHUB_REPO ?? '' })
    : null;
  const youtube = new YouTubeClient({ apiKey: env.YOUTUBE_API_KEY });
  try {
    const result = await revalidateGrade({
      grade,
      youtube,
      github,
      region: regionOf(env),
      now: new Date(scheduledTime),
    });
    log('revalidate-done', { ...result, problemIds: result.problemIds.slice(0, 50) });
  } finally {
    log('youtube-quota', { route: 'cron', units: youtube.units, byEndpoint: youtube.unitsByEndpoint });
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const cors = decideCors(request.headers.get('Origin'), rulesFor(env));
    let response: Response;
    try {
      response = await route(request, env, ctx, cors);
    } catch (error) {
      log('internal-error', { message: (error as Error).message });
      response = apiError('internal-error', 500);
    }
    return cors.kind === 'allow' ? withHeaders(response, corsHeaders(cors)) : response;
  },

  async scheduled(controller, env): Promise<void> {
    await runRevalidation(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
