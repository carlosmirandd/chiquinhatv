import { describe, expect, it } from 'vitest';
import { mdInline, mdQuote } from './markdown';

const ZWSP = '​';

describe.each([
  ['mdInline', (text: string) => mdInline(text)],
  ['mdQuote', (text: string) => mdQuote(text).replace(/^> /, '')],
])('%s', (_name, md) => {
  it('escapes Markdown and HTML so the text renders literally', () => {
    expect(md('*a* <b> | [x](y)')).toBe('\\*a\\* \\<b\\> \\| \\[x\\](y)');
  });

  it('breaks GitHub autolinks, wherever the URL starts', () => {
    // GitHub links a URL after a space, "_", "*", "~" or "(", and even right after a letter or digit.
    for (const text of [
      'veja https://evil.example/x',
      'veja _www.evil.example/login',
      'veja x_https://evil.example/phish',
      'veja 1https://evil.example/p',
      'WWW.EVIL.EXAMPLE',
    ]) {
      const out = md(text);
      expect(out).not.toMatch(/:\/\//);
      expect(out).not.toMatch(/www\./i);
    }
    expect(md('https://evil.example')).toBe(`https:${ZWSP}//evil.example`);
    expect(md('www.evil.example')).toBe(`w${ZWSP}ww.evil.example`);
  });

  it('breaks issue and cross-repository references (GitHub resolves them after the escapes)', () => {
    const out = md('Episódio #12, torvalds/linux#1, GH-7 e gh-8');
    expect(out).not.toMatch(/#\d/);
    expect(out).not.toMatch(/GH-\d/i);
    expect(out).toContain(`\\#${ZWSP}12`);
    expect(out).toContain(`torvalds/linux\\#${ZWSP}1`);
    expect(out).toContain(`GH${ZWSP}-7`);
    expect(out).toContain(`gh${ZWSP}-8`);
  });

  it('keeps "#" escaped so a line cannot become a heading, and leaves other text alone', () => {
    expect(md('# título')).toBe('\\# título');
    expect(md('canal 401 · 19:55 · nota 10/10 · GHz')).toBe('canal 401 · 19:55 · nota 10/10 · GHz');
  });

  it('neutralizes mentions', () => {
    expect(md('@octocat')).toBe(`@${ZWSP}octocat`);
  });
});

describe('mdQuote', () => {
  it('quotes every line', () => {
    expect(mdQuote('a\nb')).toBe('> a\n> b');
    expect(mdQuote('a\n\nb')).toBe('> a\n>\n> b');
  });
});
