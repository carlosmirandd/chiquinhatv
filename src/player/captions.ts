/**
 * Caption track choice (pure). The embedded player lists a video's tracks and the languages YouTube can translate
 * them into through its captions module (`getOption('captions', 'tracklist' | 'translationLanguages')`). Those calls
 * are not in the IFrame API reference, so everything here accepts whatever comes back and degrades to "no choice".
 *
 * Preferences:
 *   captionLang         'auto' | 'translate' | <languageCode of a track>
 *   captionTranslateTo  language to translate into, and the language "auto" looks for first (default 'pt')
 */

export interface CaptionTrack {
  languageCode: string;
  /** Name shown by YouTube, in the player's interface language. */
  name: string;
  /** Automatic speech recognition (auto-generated) track. */
  asr: boolean;
  /** The object as the player gave it: setOption wants it back. */
  raw: Record<string, unknown>;
}

export interface CaptionLanguage {
  languageCode: string;
  name: string;
}

export interface CaptionChoice {
  track: CaptionTrack;
  /** Language the track is translated into, or null for the track as it is. */
  translateTo: string | null;
}

/** 'pt-BR' → 'pt'. */
export const baseLang = (code: string) => code.toLowerCase().split(/[-_]/)[0] ?? '';

const text = (v: unknown) => (typeof v === 'string' ? v : '');

function trackName(raw: Record<string, unknown>): string {
  const name =
    raw.displayName ?? raw.languageName ?? (raw.name as { simpleText?: unknown } | undefined)?.simpleText;
  return text(name) || text(raw.languageCode);
}

export function normalizeTracks(value: unknown): CaptionTrack[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const raw = item as Record<string, unknown>;
    const languageCode = text(raw.languageCode);
    if (!languageCode) return [];
    return [{ languageCode, name: trackName(raw), asr: raw.kind === 'asr', raw }];
  });
}

export function normalizeLanguages(value: unknown): CaptionLanguage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const raw = item as Record<string, unknown>;
    const languageCode = text(raw.languageCode);
    return languageCode ? [{ languageCode, name: text(raw.languageName) || languageCode }] : [];
  });
}

/** The track in a language, human-made first. */
function trackIn(tracks: readonly CaptionTrack[], code: string): CaptionTrack | undefined {
  const matches = tracks.filter((t) => baseLang(t.languageCode) === baseLang(code));
  return matches.find((t) => t.languageCode === code && !t.asr) ?? matches.find((t) => !t.asr) ?? matches[0];
}

/** The translation target matching a language: the exact code first ('pt'), then any of its variants. */
export function translationTarget(
  languages: readonly CaptionLanguage[],
  code: string,
): CaptionLanguage | undefined {
  return (
    languages.find((l) => l.languageCode === code) ??
    languages.find((l) => baseLang(l.languageCode) === baseLang(code))
  );
}

/** The track YouTube translates from: a human-made one when there is one (better source than speech recognition). */
const translationSource = (tracks: readonly CaptionTrack[]) => tracks.find((t) => !t.asr) ?? tracks[0];

/**
 * What to show for the viewer's preferences:
 * - a track language: that track (or "auto" when this video does not have it);
 * - 'translate': the video's main track translated into `translateTo`;
 * - 'auto': a track already in `translateTo`; else the main track translated into it; else the main track.
 */
export function pickCaption(
  tracks: readonly CaptionTrack[],
  languages: readonly CaptionLanguage[],
  pref: string,
  translateTo: string,
): CaptionChoice | null {
  if (!tracks.length) return null;
  const source = translationSource(tracks);
  if (!source) return null;
  if (pref !== 'auto' && pref !== 'translate') {
    const chosen = tracks.find((t) => t.languageCode === pref) ?? trackIn(tracks, pref);
    if (chosen) return { track: chosen, translateTo: null };
  }
  const target = translationTarget(languages, translateTo);
  if (pref === 'translate') {
    if (target && baseLang(source.languageCode) !== baseLang(target.languageCode)) {
      return { track: source, translateTo: target.languageCode };
    }
    const native = trackIn(tracks, translateTo);
    return { track: native ?? source, translateTo: null };
  }
  const native = trackIn(tracks, translateTo);
  if (native) return { track: native, translateTo: null };
  if (target) return { track: source, translateTo: target.languageCode };
  return { track: source, translateTo: null };
}

/** The object setOption('captions', 'track', …) takes. */
export function trackOption(choice: CaptionChoice): Record<string, unknown> {
  return choice.translateTo
    ? { ...choice.track.raw, translationLanguage: { languageCode: choice.translateTo } }
    : choice.track.raw;
}

/** One option per language of the video (the human-made track wins over the automatic one). */
export function trackOptions(tracks: readonly CaptionTrack[]): CaptionTrack[] {
  const seen = new Map<string, CaptionTrack>();
  for (const track of tracks) {
    const kept = seen.get(track.languageCode);
    if (!kept || (kept.asr && !track.asr)) seen.set(track.languageCode, track);
  }
  return [...seen.values()];
}
