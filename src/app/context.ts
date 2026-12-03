/**
 * AppContext: the one object every UI module receives. It wires state, events, data and the player.
 */
import { CONFIG } from '../config';
import { Clock } from '../core/clock';
import { GradeService, isKidsChannel, zappableChannels } from '../data/grade';
import { FailedVideos } from '../player/failed';
import { LivePlayer } from '../player/livePlayer';
import { EventBus, type AppEvents } from '../state/events';
import { createAppStore, type AppState, type Store } from '../state/store';
import type { Channel } from '../types';

export interface AppContext {
  store: Store<AppState>;
  bus: EventBus<AppEvents>;
  grade: GradeService;
  failed: FailedVideos;
  /** Created in main.ts once the player host exists. */
  player: LivePlayer;
  /** Current time (epoch ms), corrected by the shared clock. `?t=<ISO date>` shifts it for demos/tests. */
  now(): number;
  /** Shared clock (offset against the server time). */
  clock: Clock;
  /** Tune a channel (remembers the previous one). */
  tune(channelId: string): void;
  /** CH+ / CH− over the channels allowed by the current filters/kids mode. */
  zap(delta: 1 | -1): void;
  /** Back to the previously tuned channel. */
  lastChannel(): void;
  randomChannel(): void;
  /** Channel allowed to be tuned in the current mode (kids mode only allows kids channels). */
  canTune(channel: Channel): boolean;
}

function clockOffset(): number {
  try {
    const t = new URLSearchParams(location.search).get('t');
    if (!t) return 0;
    const target = Date.parse(t);
    return Number.isFinite(target) ? target - Date.now() : 0;
  } catch {
    return 0;
  }
}

export function createContext(): Omit<AppContext, 'player'> & { player: LivePlayer | null } {
  const bus = new EventBus<AppEvents>();
  const store = createAppStore();
  const offset = clockOffset();
  const clock = new Clock(CONFIG.workerUrl);
  const now = () => clock.now() + offset;
  // Failure expiries count real elapsed time (they are saved for later visits): never the ?t= demo shift.
  const failed = new FailedVideos(() => clock.now());
  const grade = new GradeService(bus);

  const ctx = {
    store,
    bus,
    grade,
    failed,
    player: null as LivePlayer | null,
    now,
    clock,
    canTune(channel: Channel) {
      return !store.get().kids || isKidsChannel(channel);
    },
    tune(channelId: string) {
      const channel = grade.channel(channelId);
      if (!channel || !ctx.canTune(channel)) return;
      const s = store.get();
      if (s.channelId === channelId) return;
      const recent = [channelId, ...s.recent.filter((id) => id !== channelId)].slice(0, 9);
      store.set({ channelId, previousChannelId: s.channelId, recent });
    },
    zap(delta: 1 | -1) {
      const list = zappableChannels(grade.channels(), store.get());
      if (!list.length) return;
      let idx = list.findIndex((c) => c.id === store.get().channelId);
      // From a channel outside the list (hidden by a filter), CH+ starts at the first and CH− at the last.
      if (idx < 0) idx = delta > 0 ? -1 : 0;
      const next = list[(idx + delta + list.length) % list.length]!;
      ctx.tune(next.id);
    },
    lastChannel() {
      const prev = store.get().previousChannelId;
      if (prev) ctx.tune(prev);
    },
    randomChannel() {
      const list = zappableChannels(grade.channels(), store.get()).filter((c) => c.id !== store.get().channelId);
      const pick = list[Math.floor(Math.random() * list.length)];
      if (pick) ctx.tune(pick.id);
    },
  };
  return ctx;
}

export function defaultChannelId(ctx: Pick<AppContext, 'grade' | 'store'>): string | undefined {
  const s = ctx.store.get();
  const prefer = s.kids ? CONFIG.defaultKidsChannel : CONFIG.defaultChannel;
  const list = ctx.grade.channels().filter((c) => !s.kids || isKidsChannel(c));
  return (list.find((c) => c.id === prefer) ?? list[0])?.id;
}
