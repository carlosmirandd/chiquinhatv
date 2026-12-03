/**
 * Weekly site refresh (cron). The Pages site publishes YouTube API data (titles, durations) that must never be older
 * than 30 days, and `.github/workflows/deploy.yml` rebuilds it every Monday at 10:00 UTC. But GitHub disables the
 * scheduled workflows of a public repository after 60 days without commits, and then nothing refreshes the data.
 *
 * So the Worker's Monday cron (09:00 UTC) checks that the weekly SCHEDULE produced a successful Deploy on `main` in the
 * last week. When it did not (schedule disabled, last week's run failed), it re-enables a workflow that GitHub
 * disabled for inactivity and starts it with `workflow_dispatch` (dispatched runs are never auto-disabled). While the
 * schedule is healthy it does nothing, so there is no second deploy. Only scheduled runs count: the Worker's own
 * dispatch of last Monday 09:00 is a few seconds less than a week old and would otherwise make it skip every other
 * week. A workflow the owner disabled by hand is left alone. Best effort: errors are returned for the logs, never
 * thrown.
 *
 * Cost: 1 GitHub call in a normal week, at most 4 (well inside the cron's subrequest budget).
 */
import { GitHubError, type GitHubClient } from './github';

export const DEPLOY_WORKFLOW = 'deploy.yml';
export const DEPLOY_REF = 'main';
/** The trigger whose health is checked: deploy.yml's weekly `schedule` (Mondays 10:00 UTC). */
export const DEPLOY_EVENT = 'schedule';
/** A scheduled deploy newer than this means the weekly schedule is working (last Monday's run is 6 days 23 h old). */
export const DEPLOY_MAX_AGE_MS = 7 * 86_400_000;

export type RefreshResult =
  | { action: 'fresh'; lastSuccess: string }
  | { action: 'dispatched'; enabled: boolean; lastSuccess: string | null }
  | { action: 'skipped'; reason: 'workflow-disabled'; state: string }
  | { action: 'failed'; status: number; message: string };

export async function refreshSite(github: GitHubClient, now: Date): Promise<RefreshResult> {
  try {
    const last = await github.latestSuccessfulRun(DEPLOY_WORKFLOW, DEPLOY_REF, DEPLOY_EVENT);
    const lastSuccess = last?.created_at ?? null;
    const age = lastSuccess ? now.getTime() - Date.parse(lastSuccess) : Infinity;
    if (lastSuccess && age < DEPLOY_MAX_AGE_MS) return { action: 'fresh', lastSuccess };

    const { state } = await github.workflow(DEPLOY_WORKFLOW);
    let enabled = false;
    if (state === 'disabled_inactivity') {
      await github.enableWorkflow(DEPLOY_WORKFLOW);
      enabled = true;
    } else if (state !== 'active') {
      return { action: 'skipped', reason: 'workflow-disabled', state };
    }
    await github.dispatchWorkflow(DEPLOY_WORKFLOW, DEPLOY_REF);
    return { action: 'dispatched', enabled, lastSuccess };
  } catch (error) {
    return {
      action: 'failed',
      status: error instanceof GitHubError ? error.status : 0,
      message: (error as Error).message,
    };
  }
}
