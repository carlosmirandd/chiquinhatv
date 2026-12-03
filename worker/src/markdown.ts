/**
 * Markdown helpers for the issues the Worker writes. Everything interpolated into an issue (YouTube titles, grade
 * names, notes typed by viewers) is untrusted text: it is escaped so it renders literally and cannot inject links,
 * images, HTML, mentions, issue references or table cells.
 *
 * Backslash escapes are not enough for what GitHub adds after rendering the Markdown: autolinks (`www.x`,
 * `https://x`, even glued to a word as in `x_https://x`), @mentions and references (`#12`, `owner/repo#12`,
 * `GH-12`) are found in the rendered text, where the escapes are already gone. Those are broken with an invisible
 * zero-width space (U+200B) instead, so the text still reads the same.
 */

/** Characters with a meaning in GitHub-flavoured Markdown (or HTML) when they appear inline. */
const MD_SPECIALS = /[\\`*_[\]<>|~#!{}]/g;
const ZWSP = '​';

/** Escapes one line and breaks what GitHub would turn into a link, a mention or a reference. */
function literal(line: string): string {
  return (
    line
      .replace(MD_SPECIALS, (c) => `\\${c}`)
      // @mentions and e-mail autolinks.
      .replace(/@(?=[A-Za-z0-9])/g, `@${ZWSP}`)
      // URL autolinks (`https://`, `ftp://`…) and `www.` autolinks.
      .replace(/:\/\//g, `:${ZWSP}//`)
      .replace(/w(?=ww\.)/gi, (w) => `${w}${ZWSP}`)
      // Issue and cross-repository references. The backslash before `#` stays, so `# x` cannot become a heading.
      .replace(/#(?=\d)/g, `#${ZWSP}`)
      .replace(/(gh)-(?=\d)/gi, `$1${ZWSP}-`)
  );
}

/** One line of literal text (newlines become spaces), optionally truncated to `max` characters. */
export function mdInline(text: string, max = 0): string {
  let clean = text.replace(/\s+/g, ' ').trim();
  if (max > 0 && Array.from(clean).length > max)
    clean = `${Array.from(clean)
      .slice(0, max - 1)
      .join('')}…`;
  return literal(clean);
}

/** A literal multi-line block quote. */
export function mdQuote(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${literal(line)}`.trimEnd())
    .join('\n');
}

/** `2026-12-07 09:00 UTC` (minute precision is enough for humans). */
export function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export type Text = string | { pt: string; en: string };

/** Issues are written in Portuguese (the curators' language). */
export function textPt(text: Text | undefined): string {
  if (!text) return '';
  return typeof text === 'string' ? text : text.pt || text.en || '';
}

export const youtubeWatchUrl = (videoId: string): string => `https://www.youtube.com/watch?v=${videoId}`;
