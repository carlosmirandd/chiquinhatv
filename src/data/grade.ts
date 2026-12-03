/**
 * Loads public/grade.json and merges it with the viewer's own channels (from localStorage).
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

  constructor(private bus: EventBus<AppEvents>) {}

  async load(): Promise<Grade> {
    const res = await fetch(appUrl('grade.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`grade.json: HTTP ${res.status}`);
    this.base = (await res.json()) as Grade;
    return this.rebuild();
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
