import { describe, expect, it } from 'vitest';
import {
  findYouTubeLinks,
  oembedUrl,
  parseYouTubeInput,
  safeYouTubeUrl,
  splitPastedText,
  thumbnailUrl,
  watchUrl,
} from './youtubeUrls';

const VID = 'dQw4w9WgXcQ';
const LIST = 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG';

describe('parseYouTubeInput', () => {
  it.each([
    [VID],
    [`https://www.youtube.com/watch?v=${VID}`],
    [`https://youtube.com/watch?feature=share&v=${VID}&t=42s`],
    [`http://m.youtube.com/watch?v=${VID}`],
    [`https://music.youtube.com/watch?v=${VID}`],
    [`https://youtu.be/${VID}?si=abc`],
    [`youtu.be/${VID}`],
    [`www.youtube.com/watch?v=${VID}`],
    [`https://www.youtube.com/embed/${VID}?start=3`],
    [`https://www.youtube-nocookie.com/embed/${VID}`],
    [`https://www.youtube.com/live/${VID}`],
    [`<https://youtu.be/${VID}>`],
    [`"https://youtu.be/${VID}".`],
  ])('reads a video from %s', (input) => {
    expect(parseYouTubeInput(input)).toEqual({ kind: 'video', id: VID });
  });

  it('reads playlists from URLs and raw ids', () => {
    expect(parseYouTubeInput(`https://www.youtube.com/playlist?list=${LIST}`)).toEqual({ kind: 'playlist', id: LIST });
    expect(parseYouTubeInput(LIST)).toEqual({ kind: 'playlist', id: LIST });
    expect(parseYouTubeInput(`https://www.youtube.com/embed/videoseries?list=${LIST}`)).toEqual({ kind: 'playlist', id: LIST });
  });

  it('keeps the video of a link opened inside a playlist', () => {
    expect(parseYouTubeInput(`https://www.youtube.com/watch?v=${VID}&list=${LIST}&index=3`)).toEqual({
      kind: 'playlist',
      id: LIST,
      videoId: VID,
    });
    expect(parseYouTubeInput(`https://youtu.be/${VID}?list=${LIST}`)).toEqual({ kind: 'playlist', id: LIST, videoId: VID });
  });

  it('imports only the video of mixes, watch-later and liked lists', () => {
    expect(parseYouTubeInput(`https://www.youtube.com/watch?v=${VID}&list=RD${VID}&start_radio=1`)).toEqual({
      kind: 'video',
      id: VID,
    });
    expect(parseYouTubeInput(`https://www.youtube.com/watch?v=${VID}&list=WL`)).toEqual({ kind: 'video', id: VID });
    expect(parseYouTubeInput(`https://www.youtube.com/playlist?list=RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs`)).toEqual({
      kind: 'invalid',
    });
  });

  it('imports only the video of watch-queue (TL…) and UL… lists, which the Worker cannot read', () => {
    for (const list of ['TLPQMDMxMjIwMjYabcdef', 'TLGGx0sYbCqOb8TB', 'ULabcdefghijk']) {
      expect(parseYouTubeInput(`https://www.youtube.com/watch?v=${VID}&list=${list}`)).toEqual({ kind: 'video', id: VID });
      expect(parseYouTubeInput(`https://youtu.be/${VID}?list=${list}`)).toEqual({ kind: 'video', id: VID });
      expect(parseYouTubeInput(`https://www.youtube.com/playlist?list=${list}`)).toEqual({ kind: 'invalid' });
      expect(parseYouTubeInput(list)).toEqual({ kind: 'invalid' });
    }
    expect(findYouTubeLinks(`https://www.youtube.com/watch?v=${VID}&list=TLPQMDMxMjIwMjYabcdef`)).toEqual([watchUrl(VID)]);
  });

  it('flags shorts and channel pages', () => {
    expect(parseYouTubeInput(`https://www.youtube.com/shorts/${VID}`)).toEqual({ kind: 'short' });
    expect(parseYouTubeInput('https://www.youtube.com/@chiquinha')).toEqual({ kind: 'channel' });
    expect(parseYouTubeInput('https://www.youtube.com/channel/UC1234567890abcdefghij')).toEqual({ kind: 'channel' });
  });

  it('rejects other hosts and garbage', () => {
    expect(parseYouTubeInput(`https://evil.example/watch?v=${VID}`)).toEqual({ kind: 'invalid' });
    expect(parseYouTubeInput(`https://youtube.com.evil.example/watch?v=${VID}`)).toEqual({ kind: 'invalid' });
    expect(parseYouTubeInput(`javascript:alert(1)//youtube.com/watch?v=${VID}`)).toEqual({ kind: 'invalid' });
    expect(parseYouTubeInput('https://www.youtube.com/watch?v=short')).toEqual({ kind: 'invalid' });
    expect(parseYouTubeInput('hello')).toEqual({ kind: 'invalid' });
    expect(parseYouTubeInput('   ')).toEqual({ kind: 'invalid' });
  });
});

describe('splitPastedText', () => {
  it('parses one entry per line and ignores blank lines', () => {
    const lines = splitPastedText(`${VID}\n\nhttps://youtu.be/${VID}\r\n${LIST}\n`);
    expect(lines.map((l) => l.parsed.kind)).toEqual(['video', 'video', 'playlist']);
  });

  it('takes only links from lines with words, so plain words are never ids', () => {
    const lines = splitPastedText(`Interesting video: https://youtu.be/${VID} enjoy\nAbsolutely!`);
    expect(lines).toEqual([
      { raw: `https://youtu.be/${VID}`, parsed: { kind: 'video', id: VID } },
      { raw: 'Absolutely!', parsed: { kind: 'invalid' } },
    ]);
    expect(splitPastedText('just some words here')).toEqual([{ raw: 'just some words here', parsed: { kind: 'invalid' } }]);
  });

  it('caps the number of entries', () => {
    const text = Array.from({ length: 20 }, () => VID).join('\n');
    expect(splitPastedText(text, 5)).toHaveLength(5);
  });
});

describe('findYouTubeLinks', () => {
  it('extracts canonical links from shared text, without bare ids', () => {
    expect(findYouTubeLinks(`Olha isso https://youtu.be/${VID}?si=x`, null, `${VID} https://www.youtube.com/playlist?list=${LIST}`)).toEqual([
      watchUrl(VID),
      `https://www.youtube.com/playlist?list=${LIST}`,
    ]);
    expect(findYouTubeLinks('nothing here', undefined)).toEqual([]);
  });
});

describe('url builders', () => {
  it('rebuilds URLs from ids', () => {
    expect(watchUrl(VID, 61.7)).toBe(`https://www.youtube.com/watch?v=${VID}&t=61s`);
    expect(thumbnailUrl(VID)).toBe(`https://i.ytimg.com/vi/${VID}/mqdefault.jpg`);
    expect(oembedUrl(VID)).toBe(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(VID))}`);
  });

  it('keeps only https YouTube links from metadata', () => {
    expect(safeYouTubeUrl('https://www.youtube.com/@chiquinha')).toBe('https://www.youtube.com/@chiquinha');
    expect(safeYouTubeUrl('http://www.youtube.com/@chiquinha')).toBeUndefined();
    expect(safeYouTubeUrl('https://evil.example/')).toBeUndefined();
    expect(safeYouTubeUrl(42)).toBeUndefined();
  });
});
