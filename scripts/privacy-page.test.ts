/**
 * public/privacidade.html carries what the YouTube API Services Developer Policies (III.A.2) ask of an API client's
 * privacy policy, in both of its languages: that the app uses YouTube API Services, links to the YouTube Terms of
 * Service and the Google Privacy Policy, and what the app keeps (on the device only).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const HTML = readFileSync(new URL('../public/privacidade.html', import.meta.url), 'utf8');
const YT_TERMS = 'https://www.youtube.com/t/terms';
const GOOGLE_PRIVACY = 'https://policies.google.com/privacy';

function article(id: string): string {
  const m = new RegExp(`<article id="${id}"[^>]*>([\\s\\S]*?)</article>`).exec(HTML);
  if (!m) throw new Error(`no <article id="${id}">`);
  return m[1]!;
}

const paragraphs = (html: string) =>
  [...html.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1]!.replace(/\s+/g, ' '));

const LANGS = [
  {
    id: 'pt',
    notice: /A ChiquinhaTV usa os <strong>Serviços de API do YouTube<\/strong>/,
    onDevice: /não saem do aparelho/,
  },
  {
    id: 'en',
    notice: /ChiquinhaTV uses <strong>YouTube API Services<\/strong>/,
    onDevice: /never leaves the device/,
  },
];

describe('privacy page: YouTube API Services notice (Developer Policies III.A.2)', () => {
  for (const lang of LANGS) {
    describe(lang.id, () => {
      const text = article(lang.id);

      it('says the app uses YouTube API Services, next to the YouTube Terms and the Google Privacy Policy', () => {
        const notice = paragraphs(text).find((p) => lang.notice.test(p));
        expect(notice, 'notice paragraph').toBeDefined();
        expect(notice).toContain(`href="${YT_TERMS}"`);
        expect(notice).toContain(`href="${GOOGLE_PRIVACY}"`);
        // Both APIs the app relies on are named.
        expect(notice).toMatch(/IFrame Player API/);
        expect(notice).toMatch(/YouTube Data API/);
      });

      it('explains that what the app keeps stays on the device, and for how long YouTube data is kept', () => {
        expect(text).toMatch(lang.onDevice);
        expect(text).toMatch(/30 (dias|days)/);
      });
    });
  }

  it('opens the external documents in a new tab without leaking the opener', () => {
    for (const m of HTML.matchAll(/<a href="(https:[^"]+)"([^>]*)>/g)) {
      expect(m[2], m[1]).toContain('rel="noopener noreferrer"');
      expect(m[2], m[1]).toContain('target="_blank"');
    }
  });
});
