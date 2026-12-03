import { describe, expect, it } from 'vitest';
import { GitHubClient, type GitHubIssue } from './github';
import { GRADE_ISSUE_MARKER, parseGrade, problemIdsMarker, type GradeData } from './grade';
import { revalidateGrade } from './revalidate';
import { YouTubeClient, type ApiVideo, type FetchFn } from './youtube';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';

const grade = parseGrade({
  programs: {
    songs: {
      title: 'Cantigas',
      episodes: [
        { id: A, title: 'A' },
        { id: B, title: 'B' },
      ],
    },
  },
  channels: [
    {
      id: 'chiquinha-kids',
      number: 101,
      name: 'Chiquinha Kids',
      schedule: [{ program: 'songs' }],
      fallback: 'songs',
    },
  ],
}) as GradeData;

const video = (id: string, embeddable = true): ApiVideo => ({
  id,
  snippet: { title: id, channelTitle: 'c', liveBroadcastContent: 'none' },
  contentDetails: { duration: 'PT2M' },
  status: { uploadStatus: 'processed', privacyStatus: 'public', embeddable },
});

/** YouTube that knows `videos`; every other id is "not found". */
function youtube(videos: ApiVideo[]): YouTubeClient {
  const fetch: FetchFn = async (url) => {
    const ids = (new URL(url).searchParams.get('id') ?? '').split(',');
    return Response.json({ items: videos.filter((v) => ids.includes(v.id)) });
  };
  return new YouTubeClient({ apiKey: 'k', fetch });
}

interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

/** In-memory GitHub with a list of open issues; records every call. */
function github(open: GitHubIssue[]): { client: GitHubClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchFn = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const path = u.pathname.replace('/repos/owner/repo', '');
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, path, ...(body ? { body } : {}) });
    expect(init?.headers?.['User-Agent']).toBe('chiquinhatv-worker');
    expect(init?.headers?.Authorization).toBe('Bearer t');
    if (method === 'GET') return Response.json(u.searchParams.get('labels') === 'grade' ? open : []);
    if (method === 'POST' && path === '/issues')
      return Response.json({ number: 7, title: '', state: 'open', html_url: '' }, { status: 201 });
    return Response.json({ number: 1, title: '', state: 'open', html_url: '' });
  };
  return { client: new GitHubClient({ token: 't', repo: 'owner/repo', fetch }), calls };
}

const now = new Date('2026-12-07T09:00:00Z');
const openIssue = (ids: string[]): GitHubIssue => ({
  number: 3,
  title: 'Vídeos indisponíveis na grade',
  body: `${GRADE_ISSUE_MARKER}\n${problemIdsMarker(ids.map((videoId) => ({ videoId, reason: 'not-found', usages: [] })))}`,
  state: 'open',
  html_url: '',
});

describe('revalidateGrade', () => {
  it('opens one issue labelled "grade" when a video breaks', async () => {
    const gh = github([]);
    const result = await revalidateGrade({
      grade,
      youtube: youtube([video(A), video(B, false)]),
      github: gh.client,
      region: 'BR',
      now,
    });
    expect(result).toMatchObject({
      total: 2,
      checked: 2,
      problems: 1,
      units: 1,
      issue: 'created',
      issueNumber: 7,
      problemIds: [B],
    });
    const create = gh.calls.find((c) => c.method === 'POST' && c.path === '/issues');
    expect(create?.body).toMatchObject({ title: 'Vídeos indisponíveis na grade', labels: ['grade'] });
    expect(String(create?.body?.body)).toContain('O dono desativou a incorporação');
  });

  it('updates the open issue and comments only about new problems', async () => {
    const gh = github([openIssue([A])]);
    const result = await revalidateGrade({
      grade,
      youtube: youtube([]),
      github: gh.client,
      region: 'BR',
      now,
    });
    expect(result).toMatchObject({ problems: 2, issue: 'updated', issueNumber: 3 });
    // The comment goes first: if it fails, the body still lists only last week's ids.
    expect(gh.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /issues',
      'POST /issues/3/comments',
      'PATCH /issues/3',
    ]);
    expect(String(gh.calls[1]?.body?.body)).toContain(B);
  });

  it('announces new problems before recording them, so a failed comment is retried next week', async () => {
    // Week N: the comment fails after GitHub accepted nothing else.
    const weekN = github([openIssue([A])]);
    const failing = weekN.client;
    failing.comment = async () => {
      throw new Error('GitHub POST /issues/3/comments: 502 Bad Gateway');
    };
    await expect(
      revalidateGrade({ grade, youtube: youtube([]), github: failing, region: 'BR', now }),
    ).rejects.toThrow('502');
    // The body (and its hidden list of known ids) was not updated, so B is still "new" next week.
    expect(weekN.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /issues']);

    const weekN1 = github([openIssue([A])]);
    await revalidateGrade({ grade, youtube: youtube([]), github: weekN1.client, region: 'BR', now });
    const comment = weekN1.calls.find((c) => c.method === 'POST' && c.path === '/issues/3/comments');
    expect(String(comment?.body?.body)).toContain(B);
  });

  it('does not comment when the problems are the same as last week', async () => {
    const gh = github([openIssue([A, B])]);
    await revalidateGrade({ grade, youtube: youtube([]), github: gh.client, region: 'BR', now });
    expect(gh.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /issues', 'PATCH /issues/3']);
  });

  it('closes the issue when everything is fine again', async () => {
    const gh = github([openIssue([A])]);
    const result = await revalidateGrade({
      grade,
      youtube: youtube([video(A), video(B)]),
      github: gh.client,
      region: 'BR',
      now,
    });
    expect(result.issue).toBe('closed');
    expect(gh.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /issues',
      'POST /issues/3/comments',
      'PATCH /issues/3',
    ]);
    expect(gh.calls[2]?.body).toEqual({ state: 'closed', state_reason: 'completed' });
  });

  it('does nothing on GitHub when all is fine and no issue is open', async () => {
    const gh = github([]);
    const result = await revalidateGrade({
      grade,
      youtube: youtube([video(A), video(B)]),
      github: gh.client,
      region: 'BR',
      now,
    });
    expect(result.issue).toBe('none');
    expect(gh.calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('only reports when GitHub is not configured', async () => {
    const result = await revalidateGrade({
      grade,
      youtube: youtube([video(A)]),
      github: null,
      region: 'BR',
      now,
    });
    expect(result).toMatchObject({ issue: 'skipped', problems: 1, problemIds: [B] });
  });

  it('ignores pull requests and issues without the marker', async () => {
    const pr = { ...openIssue([A]), number: 9, pull_request: {} };
    const unrelated = { ...openIssue([A]), number: 10, body: 'written by a person' };
    const gh = github([pr, unrelated]);
    const result = await revalidateGrade({
      grade,
      youtube: youtube([video(B)]),
      github: gh.client,
      region: 'BR',
      now,
    });
    expect(result).toMatchObject({ issue: 'created', issueNumber: 7 });
  });
});
