import { describe, expect, it } from 'vitest';
import { LIMITS, type UserChannel } from '../../data/userChannels';
import {
  addVideos,
  draftFromChannel,
  draftSnapshot,
  draftToChannel,
  identityError,
  moveVideo,
  newDraft,
  removeVideoAt,
  setPeriodSource,
  videosOfSource,
} from './draft';

const NOW = Date.parse('2026-12-03T15:00:00-03:00');
const LIST = 'PL1234567890abcdef';
const vid = (n: number) => `video${String(n).padStart(6, '0')}`;

describe('draft', () => {
  it('starts empty and requires a name', () => {
    const d = newDraft('en');
    expect(d).toMatchObject({ id: null, lang: 'en', mode: 'loop', videos: [], emoji: '📺' });
    expect(identityError(d)).toBe('required');
    d.name = '   ';
    expect(identityError(d)).toBe('required');
    d.name = 'Ana';
    expect(identityError(d)).toBeNull();
  });

  it('adds sources, skips duplicates and ticks new sources in every period', () => {
    const d = newDraft('pt');
    const r1 = addVideos(d, { type: 'playlist', id: LIST }, [{ id: vid(1), src: '' }, { id: vid(2), src: '' }]);
    expect(r1).toEqual({ added: 2, duplicates: 0, overLimit: 0 });
    const r2 = addVideos(d, { type: 'video', id: vid(2) }, [{ id: vid(2), src: '' }]);
    expect(r2).toEqual({ added: 0, duplicates: 1, overLimit: 0 });
    expect(d.sources).toEqual([{ type: 'playlist', id: LIST }]);
    expect(d.videos.map((v) => v.src)).toEqual([`p:${LIST}`, `p:${LIST}`]);
    expect(d.periods.morning).toEqual([`p:${LIST}`]);
    expect(videosOfSource(d, `p:${LIST}`)).toBe(2);
  });

  it('stops at the video limit', () => {
    const d = newDraft('pt');
    const many = Array.from({ length: LIMITS.videos + 5 }, (_, i) => ({ id: vid(i), src: '' }));
    expect(addVideos(d, { type: 'playlist', id: LIST }, many)).toEqual({ added: LIMITS.videos, duplicates: 0, overLimit: 5 });
  });

  it('reorders and removes videos, dropping orphan sources', () => {
    const d = newDraft('pt');
    addVideos(d, { type: 'playlist', id: LIST }, [{ id: vid(1), src: '' }, { id: vid(2), src: '' }]);
    addVideos(d, { type: 'video', id: vid(3) }, [{ id: vid(3), src: '' }]);
    expect(moveVideo(d, 2, 0)).toBe(true);
    expect(d.videos.map((v) => v.id)).toEqual([vid(3), vid(1), vid(2)]);
    expect(moveVideo(d, 0, 0)).toBe(false);
    expect(moveVideo(d, 0, 99)).toBe(true);
    expect(d.videos.map((v) => v.id)).toEqual([vid(1), vid(2), vid(3)]);

    removeVideoAt(d, 2);
    expect(d.sources).toEqual([{ type: 'playlist', id: LIST }]);
    expect(d.periods.night).toEqual([`p:${LIST}`]);
    removeVideoAt(d, 0);
    expect(d.sources).toHaveLength(1);
  });

  it('ticks period sources in source order', () => {
    const d = newDraft('pt');
    addVideos(d, { type: 'video', id: vid(1) }, [{ id: vid(1), src: '' }]);
    addVideos(d, { type: 'video', id: vid(2) }, [{ id: vid(2), src: '' }]);
    setPeriodSource(d, 'night', `v:${vid(1)}`, false);
    expect(d.periods.night).toEqual([`v:${vid(2)}`]);
    setPeriodSource(d, 'night', `v:${vid(1)}`, true);
    expect(d.periods.night).toEqual([`v:${vid(1)}`, `v:${vid(2)}`]);
  });

  it('converts to a stored channel and back', () => {
    const d = newDraft('pt');
    d.name = '  Desenhos  ';
    d.description = 'Para a tarde';
    d.mode = 'periods';
    d.titles.morning = 'Manhã feliz';
    addVideos(d, { type: 'playlist', id: LIST }, [{ id: vid(1), src: '', duration: 100, durationAt: NOW }]);
    setPeriodSource(d, 'evening', `p:${LIST}`, false);
    const ch: UserChannel = draftToChannel(d, { id: 'u-abc12345', number: 900, timezone: 'UTC', now: NOW });
    expect(ch).toMatchObject({
      id: 'u-abc12345',
      number: 900,
      name: 'Desenhos',
      description: 'Para a tarde',
      mode: 'periods',
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(ch.programs.map((p) => [p.slot, p.title, p.sources])).toEqual([
      ['all', '', []],
      ['night', '', [`p:${LIST}`]],
      ['morning', 'Manhã feliz', [`p:${LIST}`]],
      ['afternoon', '', [`p:${LIST}`]],
      ['evening', '', []],
    ]);
    const back = draftFromChannel(ch);
    expect(back).toMatchObject({ id: 'u-abc12345', number: 900, name: 'Desenhos', titles: { morning: 'Manhã feliz' } });
    expect(draftSnapshot(back)).toBe(draftSnapshot(draftFromChannel(ch)));
  });
});
