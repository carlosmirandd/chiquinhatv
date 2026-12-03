/**
 * Minimal GitHub REST client built on `fetch`: issues, plus the few Actions calls of the weekly site refresh.
 *
 * The token is a fine-grained personal access token restricted to this repository with "Issues: read and write"
 * and "Actions: read and write" and nothing else, so even a leaked token can only touch issues and workflow runs;
 * it cannot change code, workflow files or secrets. Without the Actions permission, reports and the revalidation
 * issue keep working and only the weekly refresh fails (logged).
 */
import type { FetchFn } from './youtube';

export const USER_AGENT = 'chiquinhatv-worker';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const isValidRepo = (repo: string | undefined): repo is string => !!repo && REPO_RE.test(repo);

export interface GitHubIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  html_url: string;
  /** Present when the "issue" is actually a pull request. */
  pull_request?: unknown;
}

export interface NewIssue {
  title: string;
  body: string;
  labels: string[];
}

export interface IssuePatch {
  title?: string;
  body?: string;
  state?: 'open' | 'closed';
  state_reason?: 'completed' | 'not_planned' | 'reopened';
}

export interface Workflow {
  id: number;
  /** `active`, `disabled_inactivity` (GitHub's 60-day rule), `disabled_manually`, `disabled_fork`… */
  state: string;
}

export interface WorkflowRun {
  id: number;
  created_at: string;
  conclusion?: string | null;
  /** What started the run: `schedule`, `push`, `workflow_dispatch`… */
  event?: string;
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

export interface GitHubClientOptions {
  token: string;
  /** `owner/name`. */
  repo: string;
  fetch?: FetchFn;
  apiBase?: string;
}

export class GitHubClient {
  private readonly token: string;
  private readonly repo: string;
  private readonly fetchFn: FetchFn;
  private readonly apiBase: string;

  constructor(options: GitHubClientOptions) {
    if (!isValidRepo(options.repo)) throw new Error('GITHUB_REPO must look like "owner/name"');
    this.token = options.token;
    this.repo = options.repo;
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.apiBase = (options.apiBase ?? 'https://api.github.com').replace(/\/$/, '');
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.apiBase}/repos/${this.repo}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'User-Agent': USER_AGENT,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const detail =
        ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? res.statusText;
      throw new GitHubError(res.status, `GitHub ${method} ${path.split('?')[0]}: ${res.status} ${detail}`);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** Open issues (not pull requests) carrying `label`, newest first, up to `maxPages` × 100. */
  async openIssues(label: string, maxPages = 3): Promise<GitHubIssue[]> {
    const out: GitHubIssue[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const query = new URLSearchParams({
        state: 'open',
        labels: label,
        per_page: '100',
        page: String(page),
      });
      const batch = await this.request<GitHubIssue[]>('GET', `/issues?${query}`);
      out.push(...batch.filter((issue) => !issue.pull_request));
      if (batch.length < 100) break;
    }
    return out;
  }

  /** The open issue whose body contains `marker` (a hidden HTML comment the Worker wrote), if any. */
  async findOpenIssue(label: string, marker: string): Promise<GitHubIssue | null> {
    const issues = await this.openIssues(label);
    return issues.find((issue) => (issue.body ?? '').includes(marker)) ?? null;
  }

  createIssue(issue: NewIssue): Promise<GitHubIssue> {
    return this.request<GitHubIssue>('POST', '/issues', issue);
  }

  async comment(issueNumber: number, body: string): Promise<void> {
    await this.request<unknown>('POST', `/issues/${issueNumber}/comments`, { body });
  }

  updateIssue(issueNumber: number, patch: IssuePatch): Promise<GitHubIssue> {
    return this.request<GitHubIssue>('PATCH', `/issues/${issueNumber}`, patch);
  }

  // Actions ("Actions: read" for the GETs, "Actions: read and write" for enable and dispatch). `workflow` is the
  // file name, e.g. `deploy.yml`.

  workflow(workflow: string): Promise<Workflow> {
    return this.request<Workflow>('GET', `/actions/workflows/${encodeURIComponent(workflow)}`);
  }

  /**
   * The newest successful run of `workflow` on `branch` (only runs started by `event`, e.g. `schedule`, when given),
   * or null when there is none.
   */
  async latestSuccessfulRun(workflow: string, branch: string, event?: string): Promise<WorkflowRun | null> {
    const query = new URLSearchParams({
      branch,
      ...(event ? { event } : {}),
      status: 'success',
      per_page: '1',
      exclude_pull_requests: 'true',
    });
    const res = await this.request<{ workflow_runs?: WorkflowRun[] }>(
      'GET',
      `/actions/workflows/${encodeURIComponent(workflow)}/runs?${query}`,
    );
    return res.workflow_runs?.[0] ?? null;
  }

  /** Turns a disabled workflow back on (its schedule included). */
  async enableWorkflow(workflow: string): Promise<void> {
    await this.request<unknown>('PUT', `/actions/workflows/${encodeURIComponent(workflow)}/enable`);
  }

  /** Starts `workflow` on `ref` (the workflow must have a `workflow_dispatch` trigger). */
  async dispatchWorkflow(workflow: string, ref: string): Promise<void> {
    await this.request<unknown>('POST', `/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
      ref,
    });
  }
}
