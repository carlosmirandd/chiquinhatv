/**
 * The GitHub Actions workflows, read as text (no YAML dependency): the settings other parts of the project rely on.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const deploy = read('deploy.yml');
const ci = read('ci.yml');

/** The `run:` block of a named step (until the next step or job). */
function stepRun(workflow: string, name: string): string {
  const start = workflow.indexOf(`- name: ${name}`);
  expect(start, `step "${name}"`).toBeGreaterThanOrEqual(0);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n\s*- name: |\n {2}[a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('deploy.yml', () => {
  it('can be started by the Worker (workflow_dispatch) and keeps its weekly schedule', () => {
    expect(deploy).toMatch(/^\s{2}workflow_dispatch:/m);
    expect(deploy).toMatch(/^\s{2}schedule:\n\s+- cron: '0 10 \* \* 1'/m);
  });

  it('publishes a guide that overlaps the next weekly deploy', () => {
    const days = Number(/GUIDE_DAYS: (\d+)/.exec(deploy)?.[1]);
    // A week plus margin for a delayed or failed Monday run; build-pages clamps to 14.
    expect(days).toBeGreaterThanOrEqual(9);
    expect(days).toBeLessThanOrEqual(14);
  });

  it('skips the deploy with a notice, instead of failing, while YOUTUBE_API_KEY is missing', () => {
    const gate = stepRun(deploy, 'Check the YouTube API key and GitHub Pages');
    expect(gate).toContain('YOUTUBE_API_KEY');
    expect(gate).toContain('::notice');
    expect(gate).toContain('GITHUB_STEP_SUMMARY');
    expect(gate).toContain('docs/SETUP.md');
    expect(gate).not.toMatch(/exit [1-9]/);
    // Build and publish only run when the gate says so.
    expect(deploy).toMatch(/build:[\s\S]*?needs: gate[\s\S]*?if: needs\.gate\.outputs\.publish == 'true'/);
    expect(deploy).toMatch(/deploy:[\s\S]*?needs: build/);
  });
});

describe('ci.yml', () => {
  it('needs no secret (it never calls the YouTube Data API)', () => {
    expect(ci).not.toMatch(/secrets\./);
    expect(ci).not.toContain('grade:sync');
  });
});
