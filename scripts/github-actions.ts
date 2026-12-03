/**
 * GitHub Actions workflow commands for the build scripts: annotations (shown on the run page) and the job summary.
 * Outside GitHub Actions they do nothing, so local runs only print the usual console lines.
 * https://docs.github.com/actions/reference/workflow-commands-for-github-actions
 */
import { appendFileSync } from 'node:fs';

export type AnnotationLevel = 'notice' | 'warning' | 'error';
type Env = Record<string, string | undefined>;

const escapeData = (text: string) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (text: string) => escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** `::warning title=…::message`, escaped so a message can neither end the command early nor start another one. */
export function annotation(level: AnnotationLevel, title: string, message: string): string {
  return `::${level} title=${escapeProperty(title)}::${escapeData(message)}`;
}

/** Prints one annotation per message when running in GitHub Actions (the run page shows the first 10 per step). */
export function annotate(level: AnnotationLevel, title: string, messages: readonly string[], env: Env = process.env): void {
  if (env.GITHUB_ACTIONS !== 'true') return;
  for (const message of messages) console.log(annotation(level, title, message));
}

const escapeMarkdown = (text: string) => text.replace(/[\\`*_[\]<>|#]/g, '\\$&');

/** A Markdown section: a heading and one bullet per item (items are plain text, escaped). */
export function summarySection(heading: string, items: readonly string[]): string {
  return `### ${escapeMarkdown(heading)}\n\n${items.map((item) => `- ${escapeMarkdown(item)}`).join('\n')}\n\n`;
}

/** Appends Markdown to the job summary when running in GitHub Actions. */
export function appendStepSummary(markdown: string, env: Env = process.env): void {
  const file = env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, markdown);
}
