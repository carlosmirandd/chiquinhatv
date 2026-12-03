/**
 * The viewer's channels at runtime: persistence (localStorage), publication to the grade (`setUserContent`), learned
 * durations, weekly re-resolution through the Worker and preparation of shared/imported channels.
 */
import type { AppContext } from '../../app/context';
import { localTimeZone } from '../../core/time';
import { sharedToUserChannel, type SharedChannel } from '../../data/share';
import {
  applyVideoInfo,
  DURATIONS_KEY,
  expireDurationCache,
  expireMetadata,
  isChannelId,
  learnDuration,
  LIMITS,
  loadUserChannels,
  newChannelId,
  nextFreeNumber,
  rememberDuration,
  resolveNumberConflicts,
  sanitizeDurationCache,
  serializeUserChannels,
  staleVideoIds,
  toGradeContent,
  USER_CHANNELS_KEY,
  type ConvertOptions,
  type DurationCache,
  type UserChannel,
  type VideoInfo,
} from '../../data/userChannels';
import { t } from '../../i18n';
import { storage } from '../../state/store';
import type { MetaCache } from './meta';
import { hasWorker, isAbort, workerVideos, type RemoteVideo } from './resolver';

const DAY = 86_400_000;

/** Removed entry, kept by the caller to offer "undo". */
export interface Removed {
  channel: UserChannel;
  index: number;
}

/**
 * Where an undone removal goes: back at its old place in `channels`. Null when the list is full again (a channel was
 * created, duplicated or imported meanwhile): storage keeps only LIMITS.channels, so an extra one would silently be
 * lost on the next load. A channel that took the same id meanwhile (an imported share link) is never replaced: the
 * restored one gets a new id. Its number changes only if another channel took it.
 */
export function planRestore(
  channels: readonly UserChannel[],
  removed: Removed,
  opts: { limit: number; taken: ReadonlySet<number>; freshId: () => string },
): { channels: UserChannel[]; channel: UserChannel } | null {
  if (channels.length >= opts.limit) return null;
  let channel = removed.channel;
  if (channels.some((c) => c.id === channel.id)) channel = { ...channel, id: opts.freshId() };
  if (opts.taken.has(channel.number)) channel = { ...channel, number: nextFreeNumber(opts.taken) };
  const list = [...channels];
  list.splice(Math.min(removed.index, list.length), 0, channel);
  return { channels: list, channel };
}

export function remoteToInfo(v: RemoteVideo): VideoInfo {
  const info: VideoInfo = { id: v.id, title: v.title };
  if (v.author) info.author = v.author;
  if (v.duration) info.duration = v.duration;
  if (v.live) info.live = true;
  return info;
}

export class ChannelLibrary {
  private channels: UserChannel[];
  private durations: DurationCache;
  private listeners = new Set<() => void>();
  private publishTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly ctx: AppContext,
    readonly meta: MetaCache,
  ) {
    const now = ctx.now();
    const raw = storage.read<unknown>(USER_CHANNELS_KEY, null);
    this.channels = loadUserChannels(raw, now, localTimeZone());
    const rawDurations = storage.read<unknown>(DURATIONS_KEY, null);
    this.durations = sanitizeDurationCache(rawDurations, now);
    // Write the cleaned data back: expired YouTube metadata and corrupt entries leave the storage too.
    if (raw !== null) this.persist();
    if (rawDurations !== null) storage.write(DURATIONS_KEY, this.durations);
    this.publish();

    // Another tab changed the channels: follow it.
    window.addEventListener('storage', (e) => {
      if (e.key !== USER_CHANNELS_KEY) return;
      this.channels = loadUserChannels(storage.read<unknown>(USER_CHANNELS_KEY, null), this.ctx.now(), localTimeZone());
      this.publish();
      this.notify();
    });
  }

  // ---------- reading ----------

  list(): readonly UserChannel[] {
    return this.channels;
  }

  get(id: string): UserChannel | undefined {
    return this.channels.find((c) => c.id === id);
  }

  isFull(): boolean {
    return this.channels.length >= LIMITS.channels;
  }

  /** Numbers used by curated channels and by the viewer's other channels. */
  private takenNumbers(exceptId?: string): Set<number> {
    const taken = new Set(this.ctx.grade.channels().filter((c) => !c.user).map((c) => c.number));
    for (const c of this.channels) if (c.id !== exceptId) taken.add(c.number);
    return taken;
  }

  nextNumber(): number {
    return nextFreeNumber(this.takenNumbers());
  }

  /** A channel id that is not in use yet. */
  freshId(preferred?: string): string {
    if (preferred && isChannelId(preferred) && !this.get(preferred) && !this.ctx.grade.channel(preferred)) return preferred;
    let id = newChannelId();
    while (this.get(id) || this.ctx.grade.channel(id)) id = newChannelId();
    return id;
  }

  knownDuration(videoId: string): { d: number; at: number } | undefined {
    return this.durations[videoId];
  }

  /** Conversion options shared by the grade and the wizard preview. */
  convertOptions(): ConvertOptions {
    return { meta: (id) => this.meta.get(id), untitled: (n) => t('builder.videoN', n) };
  }

  // ---------- writing ----------

  /** Insert or replace (by id). The number is kept unless it collides, then the first free one is used. */
  save(channel: UserChannel): UserChannel {
    const taken = this.takenNumbers(channel.id);
    const stored = taken.has(channel.number) ? { ...channel, number: nextFreeNumber(taken) } : channel;
    const index = this.channels.findIndex((c) => c.id === stored.id);
    this.channels = index >= 0 ? this.channels.map((c, i) => (i === index ? stored : c)) : [...this.channels, stored];
    this.commit();
    return stored;
  }

  remove(id: string): Removed | null {
    const index = this.channels.findIndex((c) => c.id === id);
    const channel = this.channels[index];
    if (!channel) return null;
    this.channels = this.channels.filter((c) => c.id !== id);
    this.commit();
    return { channel, index };
  }

  /** Undo a removal (see planRestore). Null when the list is full again: nothing changes. */
  restore(removed: Removed): UserChannel | null {
    const plan = planRestore(this.channels, removed, {
      limit: LIMITS.channels,
      taken: this.takenNumbers(),
      freshId: () => this.freshId(),
    });
    if (!plan) return null;
    this.channels = plan.channels;
    this.commit();
    return plan.channel;
  }

  /** Curated channels may take numbers the viewer was using: move the viewer's channels out of the way. */
  fixNumberConflicts(): void {
    const reserved = this.ctx.grade.channels().filter((c) => !c.user).map((c) => c.number);
    const fixed = resolveNumberConflicts(this.channels, reserved);
    if (fixed === this.channels) return;
    this.channels = fixed;
    this.commit();
  }

  /** A duration measured by the player (bus 'player:duration'). Heals estimated durations. */
  learn(videoId: string, seconds: number): void {
    if (!this.channels.some((c) => c.videos.some((v) => v.id === videoId))) return;
    const now = this.ctx.now();
    const cached = this.durations[videoId];
    if (!cached || Math.abs(cached.d - seconds) > 2 || now - cached.at > DAY) {
      this.durations = rememberDuration(this.durations, videoId, seconds, now);
      storage.write(DURATIONS_KEY, this.durations);
    }
    const result = learnDuration(this.channels, videoId, seconds, now);
    if (!result.dirty) return;
    this.channels = result.channels;
    this.persist();
    if (result.scheduleChanged) {
      // The schedule self-heals: what is on air is recomputed with the real length.
      this.schedulePublish();
      this.notify();
    }
  }

  /**
   * Drop YouTube data older than 30 days. Loading does it too, but a TV can keep the app open for weeks while the
   * Worker is down or missing, and nothing gets refreshed then.
   */
  private expire(): void {
    const now = this.ctx.now();
    const durations = expireDurationCache(this.durations, now);
    if (durations !== this.durations) {
      this.durations = durations;
      storage.write(DURATIONS_KEY, durations);
    }
    const channels = expireMetadata(this.channels, now);
    if (channels === this.channels) return;
    this.channels = channels;
    this.persist();
    this.schedulePublish();
    this.notify();
  }

  /**
   * Re-resolve, through the Worker, videos whose YouTube metadata is missing or older than 7 days (it may not be
   * kept more than 30: what is older is dropped first, with or without a Worker). Videos the Worker reports as gone
   * are marked as failed, so the scheduler airs a stand-in.
   */
  async refreshStale(signal?: AbortSignal): Promise<void> {
    this.expire();
    if (!hasWorker()) return;
    const ids = staleVideoIds(this.channels, this.ctx.now());
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      let found: Map<string, RemoteVideo>;
      try {
        found = await workerVideos(chunk, signal);
      } catch (err) {
        if (!isAbort(err)) console.warn('[builder] refresh failed', err);
        return;
      }
      const infos = new Map<string, VideoInfo>();
      for (const id of chunk) {
        const v = found.get(id);
        if (!v || !v.ok) this.ctx.failed.add(id, true);
        infos.set(id, v ? remoteToInfo(v) : { id });
      }
      const next = applyVideoInfo(this.channels, infos, this.ctx.now());
      if (next !== this.channels) {
        this.channels = next;
        this.persist();
        this.schedulePublish();
        this.notify();
      }
    }
  }

  /** Without a Worker, fetch the oEmbed titles of the viewer's videos for display (session cache). */
  async fillTitles(signal?: AbortSignal): Promise<void> {
    if (hasWorker()) return;
    const ids = this.channels.flatMap((c) => c.videos.filter((v) => !v.title).map((v) => v.id));
    await this.meta.fetchMissing(ids.slice(0, 600), () => this.schedulePublish(), signal);
  }

  /**
   * Turn a shared/imported channel into a stored one. With the Worker, titles and durations are resolved first and
   * unavailable videos are left out (`skipped`); without it, durations measured on this device are reused and the
   * rest is learned while the channel airs.
   */
  async prepareShared(
    shared: SharedChannel,
    init: { id?: string; number?: number },
    signal?: AbortSignal,
  ): Promise<{ channel: UserChannel; skipped: number }> {
    const now = this.ctx.now();
    let channel = sharedToUserChannel(shared, {
      id: init.id ?? this.freshId(shared.id),
      number: init.number ?? this.nextNumber(),
      timezone: localTimeZone(),
      now,
      durations: this.durations,
    });
    let skipped = 0;
    if (hasWorker()) {
      try {
        const found = await workerVideos(
          channel.videos.map((v) => v.id),
          signal,
        );
        const infos = new Map<string, VideoInfo>();
        for (const [id, v] of found) if (v.ok) infos.set(id, remoteToInfo(v));
        const kept = channel.videos.filter((v) => infos.has(v.id));
        skipped = channel.videos.length - kept.length;
        channel = applyVideoInfo([{ ...channel, videos: kept }], infos, now)[0] as UserChannel;
      } catch (err) {
        if (isAbort(err)) throw err;
        // The Worker is down: keep everything; the weekly refresh fills it in later.
      }
    }
    return { channel, skipped };
  }

  // ---------- plumbing ----------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Push the channels to the grade now (before the grade loads it is kept and merged on load). */
  publish(): void {
    clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    this.ctx.grade.setUserContent(toGradeContent(this.channels, this.convertOptions()));
  }

  /** Coalesce background updates (titles arriving, durations learned). */
  schedulePublish(): void {
    if (this.publishTimer !== undefined) return;
    this.publishTimer = setTimeout(() => this.publish(), 800);
  }

  private commit(): void {
    this.persist();
    this.publish();
    this.notify();
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  private persist(): void {
    storage.write(USER_CHANNELS_KEY, serializeUserChannels(this.channels));
  }
}
