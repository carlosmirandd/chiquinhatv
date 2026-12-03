/**
 * Weekly revalidation (cron): re-checks every video of the published grade with `videos.list` and keeps ONE GitHub
 * issue, "Vídeos indisponíveis na grade", in sync with the result: created when something breaks, updated while
 * problems remain (with a comment when new ones appear), closed when everything is fine again.
 */
import type { GitHubClient } from './github';
import {
  GRADE_ISSUE_LABEL,
  GRADE_ISSUE_MARKER,
  GRADE_ISSUE_TITLE,
  buildAllClearComment,
  buildGradeIssueBody,
  buildGradeUpdateComment,
  collectVideoUsage,
  findProblems,
  problemIdsFromBody,
  selectBatch,
  weekSeed,
  type GradeData,
} from './grade';
import type { YouTubeClient } from './youtube';

/**
 * Videos checked per run: 40 `videos.list` calls, which leaves room for the grade download and the GitHub calls
 * inside the 50-subrequest budget of the Workers free plan.
 */
export const MAX_VIDEOS_PER_RUN = 2000;

export interface RevalidateOptions {
  grade: GradeData;
  youtube: YouTubeClient;
  /** `null` = GitHub not configured: only log the result. */
  github: GitHubClient | null;
  region: string;
  now: Date;
  maxVideos?: number;
}

export type IssueAction = 'created' | 'updated' | 'closed' | 'none' | 'skipped';

export interface RevalidateResult {
  total: number;
  checked: number;
  problems: number;
  units: number;
  issue: IssueAction;
  issueNumber?: number;
  /** Problem video ids (for the logs). */
  problemIds: string[];
}

export async function revalidateGrade(options: RevalidateOptions): Promise<RevalidateResult> {
  const { grade, youtube, github, region, now } = options;
  const usage = collectVideoUsage(grade);
  const all = [...usage.keys()];

  // The open issue (if any) tells which ids were broken last week: they are always re-checked.
  const existing = github ? await github.findOpenIssue(GRADE_ISSUE_LABEL, GRADE_ISSUE_MARKER) : null;
  const previousIds = problemIdsFromBody(existing?.body);
  const ids = selectBatch(all, options.maxVideos ?? MAX_VIDEOS_PER_RUN, weekSeed(now), previousIds);

  const checks = await youtube.checkVideos(ids, region);
  const problems = findProblems(usage, checks);
  const result: RevalidateResult = {
    total: all.length,
    checked: checks.size,
    problems: problems.length,
    units: youtube.units,
    issue: 'skipped',
    problemIds: problems.map((p) => p.videoId),
  };
  if (!github) return result;

  if (problems.length) {
    const body = buildGradeIssueBody(grade, problems, {
      checkedAt: now,
      checked: checks.size,
      total: all.length,
      region,
      units: youtube.units,
    });
    if (existing) {
      // Announce first, record second: the body carries the hidden list of known ids, so updating it before a
      // comment that then fails would make next week treat the unannounced problems as old news. In the other
      // order a failed update only means the same problems are announced again next week.
      const comment = buildGradeUpdateComment(problems, previousIds, now);
      if (comment) await github.comment(existing.number, comment);
      await github.updateIssue(existing.number, { body });
      return { ...result, issue: 'updated', issueNumber: existing.number };
    }
    const created = await github.createIssue({ title: GRADE_ISSUE_TITLE, body, labels: [GRADE_ISSUE_LABEL] });
    return { ...result, issue: 'created', issueNumber: created.number };
  }

  if (existing) {
    await github.comment(existing.number, buildAllClearComment(now, checks.size));
    await github.updateIssue(existing.number, { state: 'closed', state_reason: 'completed' });
    return { ...result, issue: 'closed', issueNumber: existing.number };
  }
  return { ...result, issue: 'none' };
}
