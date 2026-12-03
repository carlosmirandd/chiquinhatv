import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { annotate, annotation, appendStepSummary, summarySection } from './github-actions';

afterEach(() => vi.restoreAllMocks());

describe('annotations', () => {
  it('escapes the title and the message', () => {
    expect(annotation('warning', 'Grade: check, please', '100% done\nnext line')).toBe(
      '::warning title=Grade%3A check%2C please::100%25 done%0Anext line',
    );
  });

  it('are printed only in GitHub Actions', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    annotate('warning', 'Grade', ['a', 'b'], {});
    expect(log).not.toHaveBeenCalled();
    annotate('error', 'Grade', ['a', 'b'], { GITHUB_ACTIONS: 'true' });
    expect(log.mock.calls).toEqual([['::error title=Grade::a'], ['::error title=Grade::b']]);
  });
});

describe('job summary', () => {
  it('renders plain text items as a Markdown list', () => {
    expect(summarySection('2 warning(s)', ['program "lofi_radio" <x>', 'b'])).toBe(
      '### 2 warning(s)\n\n- program "lofi\\_radio" \\<x\\>\n- b\n\n',
    );
  });

  it('is appended only when GITHUB_STEP_SUMMARY is set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'summary-'));
    try {
      const file = join(dir, 'summary.md');
      appendStepSummary('one\n', { GITHUB_STEP_SUMMARY: file });
      appendStepSummary('two\n', { GITHUB_STEP_SUMMARY: file });
      appendStepSummary('ignored\n', {});
      expect(readFileSync(file, 'utf8')).toBe('one\ntwo\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
