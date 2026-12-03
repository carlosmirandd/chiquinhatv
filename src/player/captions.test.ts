import { describe, expect, it } from 'vitest';
import { normalizeLanguages, normalizeTracks, pickCaption, trackOption, trackOptions } from './captions';

const tracks = (...list: [string, boolean?][]) =>
  normalizeTracks(
    list.map(([languageCode, asr]) => ({ languageCode, displayName: languageCode, kind: asr ? 'asr' : '' })),
  );
const langs = normalizeLanguages([
  { languageCode: 'pt', languageName: 'Português' },
  { languageCode: 'es', languageName: 'Espanhol' },
  { languageCode: 'en', languageName: 'Inglês' },
]);
const pick = (t: ReturnType<typeof tracks>, pref: string, to = 'pt') => {
  const c = pickCaption(t, langs, pref, to);
  return (
    c && `${c.track.languageCode}${c.track.asr ? '(asr)' : ''}${c.translateTo ? `→${c.translateTo}` : ''}`
  );
};

describe('pickCaption', () => {
  it('auto: a Portuguese track when the video has one, human-made first', () => {
    expect(pick(tracks(['en'], ['pt', true], ['pt-BR']), 'auto')).toBe('pt-BR');
    expect(pick(tracks(['en'], ['pt', true]), 'auto')).toBe('pt(asr)');
  });

  it('auto: translates the main track into Portuguese when there is no Portuguese track', () => {
    expect(pick(tracks(['en', true], ['en']), 'auto')).toBe('en→pt');
  });

  it('auto: follows the chosen translation language', () => {
    expect(pick(tracks(['en']), 'auto', 'es')).toBe('en→es');
    expect(pick(tracks(['en'], ['es']), 'auto', 'es')).toBe('es');
  });

  it('a track language picks that track, and falls back to auto when the video lacks it', () => {
    expect(pick(tracks(['en'], ['pt']), 'en')).toBe('en');
    expect(pick(tracks(['en']), 'fr')).toBe('en→pt');
  });

  it('translate: always translates the main track, unless it is already in that language', () => {
    expect(pick(tracks(['en'], ['pt', true]), 'translate')).toBe('en→pt');
    expect(pick(tracks(['pt']), 'translate')).toBe('pt');
  });

  it('without translation languages it shows the main track as it is', () => {
    expect(pickCaption(tracks(['en']), [], 'auto', 'pt')?.translateTo).toBeNull();
  });

  it('no tracks, no choice', () => {
    expect(pickCaption([], langs, 'auto', 'pt')).toBeNull();
  });
});

describe('helpers', () => {
  it('trackOption adds the translation language to the raw track', () => {
    const [en] = tracks(['en']);
    expect(trackOption({ track: en!, translateTo: 'pt' })).toMatchObject({
      languageCode: 'en',
      translationLanguage: { languageCode: 'pt' },
    });
  });

  it('trackOptions keeps one entry per language, human-made first', () => {
    expect(
      trackOptions(tracks(['en', true], ['en'], ['pt', true])).map(
        (t) => `${t.languageCode}${t.asr ? '*' : ''}`,
      ),
    ).toEqual(['en', 'pt*']);
  });

  it('ignores junk from the player', () => {
    expect(normalizeTracks([null, 3, { foo: 1 }, { languageCode: 'en' }])).toHaveLength(1);
    expect(normalizeTracks(undefined)).toEqual([]);
    expect(normalizeLanguages('x')).toEqual([]);
  });
});
