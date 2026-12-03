import { describe, expect, it } from 'vitest';
import { GitHubClient } from './github';
import { DEPLOY_REF, DEPLOY_WORKFLOW, refreshSite } from './refresh';
import type { FetchFn } from './youtube';

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
}

interface FakeActions {
  /** created_at of the newest successful run, or null when there is none. */
  lastSuccess?: string | null;
  /** What started that run (default `schedule`). */
  event?: string;
  state?: string;
  /** HTTP status for every Actions call (e.g. 403 when the token lacks "Actions"). */
  status?: number;
}

function github(actions: FakeActions): { client: GitHubClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const path = u.pathname.replace('/repos/owner/repo', '');
    calls.push({
      method,
      path,
      query: Object.fromEntries(u.searchParams),
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    expect(init?.headers?.Authorization).toBe('Bearer t');
    if (actions.status)
      return Response.json({ message: 'Resource not accessible' }, { status: actions.status });
    const base = `/actions/workflows/${DEPLOY_WORKFLOW}`;
    if (method === 'GET' && path === `${base}/runs`) {
      const event = actions.event ?? 'schedule';
      const wanted = u.searchParams.get('event');
      const runs =
        actions.lastSuccess && (!wanted || wanted === event)
          ? [{ id: 1, created_at: actions.lastSuccess, conclusion: 'success', event }]
          : [];
      return Response.json({ total_count: runs.length, workflow_runs: runs });
    }
    if (method === 'GET' && path === base) return Response.json({ id: 9, state: actions.state ?? 'active' });
    if (method === 'PUT' && path === `${base}/enable`) return new Response(null, { status: 204 });
    if (method === 'POST' && path === `${base}/dispatches`) return new Response(null, { status: 204 });
    return Response.json({ message: 'Not Found' }, { status: 404 });
  };
  return { client: new GitHubClient({ token: 't', repo: 'owner/repo', fetch }), calls };
}

// The Worker's cron: Monday 09:00 UTC, one hour before the Deploy workflow's own schedule.
const now = new Date('2026-12-07T09:00:00Z');
const steps = (calls: Call[]) =>
  calls.map((c) => `${c.method} ${c.path.replace(`/actions/workflows/${DEPLOY_WORKFLOW}`, '<wf>')}`);

describe('refreshSite', () => {
  it('does nothing while the weekly Deploy keeps succeeding', async () => {
    const gh = github({ lastSuccess: '2026-11-30T10:04:00Z' });
    expect(await refreshSite(gh.client, now)).toEqual({
      action: 'fresh',
      lastSuccess: '2026-11-30T10:04:00Z',
    });
    expect(steps(gh.calls)).toEqual(['GET <wf>/runs']);
    expect(gh.calls[0]?.query).toMatchObject({
      branch: DEPLOY_REF,
      event: 'schedule',
      status: 'success',
      per_page: '1',
    });
  });

  it('keeps starting Deploy every week while the schedule itself does not run (its own dispatches do not count)', async () => {
    // Last Monday the Worker dispatched Deploy at 09:00:12: a few seconds less than a week ago, but not a sign that
    // the weekly schedule works. Counting it would skip every other week.
    const gh = github({ lastSuccess: '2026-11-30T09:00:12Z', event: 'workflow_dispatch' });
    expect(await refreshSite(gh.client, now)).toEqual({
      action: 'dispatched',
      enabled: false,
      lastSuccess: null,
    });
    expect(steps(gh.calls)).toEqual(['GET <wf>/runs', 'GET <wf>', 'POST <wf>/dispatches']);
  });

  it('starts Deploy on main when the last success is more than a week old', async () => {
    const gh = github({ lastSuccess: '2026-11-23T10:04:00Z' });
    expect(await refreshSite(gh.client, now)).toEqual({
      action: 'dispatched',
      enabled: false,
      lastSuccess: '2026-11-23T10:04:00Z',
    });
    expect(steps(gh.calls)).toEqual(['GET <wf>/runs', 'GET <wf>', 'POST <wf>/dispatches']);
    expect(gh.calls[2]?.body).toEqual({ ref: 'main' });
  });

  it('re-enables a workflow GitHub disabled after 60 days without commits, then starts it', async () => {
    const gh = github({ lastSuccess: null, state: 'disabled_inactivity' });
    expect(await refreshSite(gh.client, now)).toEqual({
      action: 'dispatched',
      enabled: true,
      lastSuccess: null,
    });
    expect(steps(gh.calls)).toEqual(['GET <wf>/runs', 'GET <wf>', 'PUT <wf>/enable', 'POST <wf>/dispatches']);
  });

  it('respects a workflow the owner turned off', async () => {
    const gh = github({ lastSuccess: null, state: 'disabled_manually' });
    expect(await refreshSite(gh.client, now)).toEqual({
      action: 'skipped',
      reason: 'workflow-disabled',
      state: 'disabled_manually',
    });
    expect(steps(gh.calls)).toEqual(['GET <wf>/runs', 'GET <wf>']);
  });

  it('never throws: a token without "Actions" permission is reported, not fatal', async () => {
    const gh = github({ status: 403 });
    expect(await refreshSite(gh.client, now)).toMatchObject({ action: 'failed', status: 403 });
  });
});
