/**
 * Loads public/grade.json and merges it with the viewer's own channels (from localStorage).
 *
 * The file changes with every deploy (weekly, with the YouTube data refresh): pools, order and durations, hence the
 * episodes on air. A tab that stays open across a deploy (a TV, a kiosk) would keep computing the old schedule while
 * every fresh tab computes the new one, so main.ts calls refresh() every few hours and when the tab comes back.
 */
import { appUrl } from '../app/paths';
import type { Programs } from '../core/schedule';
import type { AppEvents } from '../state/events';
import type { EventBus } from '../state/events';
import type { AppState } from '../state/store';
import type { Category, Channel, Grade, Program } from '../types';

export interface UserContent {
  channels: Channel[];
  programs: Record<string, Program>;
}

const MINE: Category = { id: 'mine', label: { pt: 'Meus canais', en: 'My channels' }, emoji: '✨', color: '#8e5cf7' };

export class GradeService {
  private base: Grade | null = null;
  private user: UserContent = { channels: [], programs: {} };
  private merged: Grade | null = null;
  private byId = new Map<string, Channel>();
  private refreshing: Promise<boolean> | null = null;
  /** performance.now() of the last request for grade.json. */
  private fetchedAt = -Infinity;

  constructor(private bus: EventBus<AppEvents>) {}

  async load(): Promise<Grade> {
    this.fetchedAt = performance.now();
    const res = await fetch(appUrl('grade.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`grade.json: HTTP ${res.status}`);
    this.base = (await res.json()) as Grade;
    return this.rebuild();
  }

  /**
   * Look for a newer grade.json (a deploy since the page loaded). When there is one it replaces the current grade
   * and `grade:changed` fires, as on the first load. Never throws: a failed or stale answer keeps the current grade.
   * A check already running is shared; with `minGap` (ms) nothing is fetched if the last request is more recent.
   * Resolves to true when the grade changed.
   */
  refresh(opts: { minGap?: number } = {}): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    if (!this.base) return Promise.resolve(false);
    if (opts.minGap && performance.now() - this.fetchedAt < opts.minGap) return Promise.resolve(false);
    this.fetchedAt = performance.now();
    this.refreshing = this.fetchNewer().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async fetchNewer(): Promise<boolean> {
    try {
      const res = await fetch(appUrl('grade.json'), { cache: 'no-cache' });
      if (!res.ok) return false;
      const next = (await res.json()) as unknown;
      if (!isGrade(next) || !this.base || !isNewer(next, this.base)) return false;
      this.base = next;
      this.rebuild();
      return true;
    } catch {
      return false;
    }
  }

  /** Called by the channel builder whenever the viewer's channels change. */
  setUserContent(content: UserContent): void {
    this.user = content;
    if (this.base) this.rebuild();
  }

  get grade(): Grade {
    if (!this.merged) throw new Error('Grade not loaded');
    return this.merged;
  }

  get loaded(): boolean {
    return !!this.merged;
  }

  channels(): Channel[] {
    return this.merged?.channels ?? [];
  }

  programs(): Programs {
    return this.merged?.programs ?? {};
  }

  channel(id: string): Channel | undefined {
    return this.byId.get(id);
  }

  channelByNumber(n: number): Channel | undefined {
    return this.channels().find((c) => c.number === n);
  }

  category(id: string): Category | undefined {
    return this.merged?.categories.find((c) => c.id === id);
  }

  private rebuild(): Grade {
    const base = this.base!;
    const hasUser = this.user.channels.length > 0;
    const merged: Grade = {
      ...base,
      categories: hasUser ? [...base.categories.filter((c) => c.id !== 'mine'), MINE] : base.categories,
      programs: { ...base.programs, ...this.user.programs },
      channels: [...base.channels, ...this.user.channels].sort((a, b) => a.number - b.number),
    };
    this.merged = merged;
    this.byId = new Map(merged.channels.map((c) => [c.id, c]));
    this.bus.emit('grade:changed', { grade: merged });
    return merged;
  }
}

/** Enough of the shape to be swapped in for the current grade. */
function isGrade(value: unknown): value is Grade {
  const g = value as Partial<Grade> | null;
  return (
    !!g &&
    typeof g === 'object' &&
    typeof g.generatedAt === 'string' &&
    Array.isArray(g.channels) &&
    Array.isArray(g.categories) &&
    !!g.programs &&
    typeof g.programs === 'object'
  );
}

/**
 * Only a later build replaces the current one: the service worker may answer from its cache on a slow link, and that
 * copy can be older than the grade already shown.
 */
function isNewer(next: Grade, current: Grade): boolean {
  const a = Date.parse(next.generatedAt);
  const b = Date.parse(current.generatedAt);
  if (Number.isFinite(a) && Number.isFinite(b)) return a > b;
  return next.generatedAt !== current.generatedAt;
}

/** True for channels allowed in kids mode. */
export function isKidsChannel(c: Channel): boolean {
  return c.category === 'kids' || !!c.tags?.includes('kids');
}

/** Channels shown in the guide and reachable with CH+/CH− for the current filters. */
export function visibleChannels(channels: Channel[], s: AppState): Channel[] {
  return channels.filter((c) => {
    if (s.kids && !isKidsChannel(c)) return false;
    if (s.category === 'favorites') {
      if (!s.favorites.includes(c.id)) return false;
    } else if (s.category !== 'all' && c.category !== s.category) return false;
    if (s.langFilter !== 'all' && c.lang !== s.langFilter && c.lang !== 'multi') return false;
    if (s.calmOnly && !c.tags?.some((t) => t === 'calm' || t === 'tea')) return false;
    return true;
  });
}

/** Channels reachable while zapping: the visible ones, or (if a filter hides everything) all allowed ones. */
export function zappableChannels(channels: Channel[], s: AppState): Channel[] {
  const visible = visibleChannels(channels, s);
  if (visible.length) return visible;
  return s.kids ? channels.filter(isKidsChannel) : channels;
}
