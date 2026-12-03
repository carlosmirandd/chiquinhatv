/**
 * Markdown helpers for the issues the Worker writes. Everything interpolated into an issue (YouTube titles, grade
 * names, notes typed by viewers) is untrusted text: it is escaped so it renders literally and cannot inject links,
 * images, HTML, mentions or table cells.
 */

/** Characters with a meaning in GitHub-flavoured Markdown (or HTML) when they appear inline. */
const MD_SPECIALS = /[\\`*_[\]<>|~#!{}]/g;

/** One line of literal text (newlines become spaces), optionally truncated to `max` characters. */
export function mdInline(text: string, max = 0): string {
  let clean = text.replace(/\s+/g, ' ').trim();
  if (max > 0 && Array.from(clean).length > max)
    clean = `${Array.from(clean)
      .slice(0, max - 1)
      .join('')}…`;
  return clean.replace(MD_SPECIALS, (c) => `\\${c}`).replace(/@(?=[A-Za-z0-9])/g, '@\u200b');
}

/** A literal multi-line block quote. */
export function mdQuote(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      `> ${line.replace(MD_SPECIALS, (c) => `\\${c}`).replace(/@(?=[A-Za-z0-9])/g, '@\u200b')}`.trimEnd(),
    )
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
