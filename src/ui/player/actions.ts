/**
 * What the player-area buttons do. Kept apart from the DOM factories so screens, panel and bar share them.
 * Anything that starts playback (goLive, powerOn) is called synchronously inside the click handler:
 * browsers only allow sound/autoplay right after a user gesture.
 */
import type { AppContext } from '../../app/context';
import { locale, t, tx } from '../../i18n';
import type { Channel, LiveSlot } from '../../types';
import { prefersReducedMotion } from '../dom';
import { toast } from '../overlay';
import type { FullscreenController } from './fullscreen';
import { channelShareUrl } from './links';
import { pauseIntent, soundIsOff } from './state';
import './strings';

/** The tuned channel, even before its slot resolves. */
export function tunedChannel(ctx: AppContext): Channel | undefined {
  const slot = ctx.player.slot;
  if (slot) return slot.channel;
  const id = ctx.store.get().channelId;
  return id ? ctx.grade.channel(id) : undefined;
}

/** "Ativar som": unmute (and lift a zero volume so the viewer actually hears something). */
export function unmute(ctx: AppContext): void {
  const s = ctx.store.get();
  ctx.store.set({ muted: false, hadGesture: true, ...(s.volume === 0 ? { volume: 60 } : {}) });
}

export function toggleMute(ctx: AppContext): void {
  if (soundIsOff(ctx.store.get())) unmute(ctx);
  else ctx.store.set({ muted: true });
}

/** "Voltar ao vivo" / "Toque para assistir". */
export function goLive(ctx: AppContext): void {
  ctx.store.set({ hadGesture: true });
  ctx.player.goLive();
}

/**
 * Pause / Continue (button beside the player, Pause/Play keys): pausing is never blocked; continuing rejoins the
 * schedule live, like "Voltar ao vivo". Must run inside the user gesture (continuing may start sound).
 */
export function togglePause(ctx: AppContext): void {
  const intent = pauseIntent(ctx.player.playerStatus, ctx.player.iframe !== null);
  if (intent === 'resume') goLive(ctx);
  else if (intent === 'pause') ctx.player.pause();
}

/** "Ligar a TV" / "Toque para continuar": power on, then start inside the same gesture. */
export function powerOnAndPlay(ctx: AppContext): void {
  ctx.store.set({ hadGesture: true });
  ctx.player.powerOn();
  ctx.player.goLive();
}

export function toggleFavorite(ctx: AppContext): void {
  const channel = tunedChannel(ctx);
  if (!channel) return;
  const favorites = ctx.store.get().favorites;
  const on = favorites.includes(channel.id);
  ctx.store.set({ favorites: on ? favorites.filter((id) => id !== channel.id) : [...favorites, channel.id] });
  toast(t(on ? 'player.fav.removed' : 'player.fav.added'), { icon: on ? 'info' : 'check' });
}

/** Share the channel (`?canal=<number>`): the system share sheet, or copy the link. */
export async function shareChannel(ctx: AppContext, slot: LiveSlot | null = ctx.player.slot): Promise<void> {
  const channel = slot?.channel ?? tunedChannel(ctx);
  if (!channel) return;
  const url = channelShareUrl(location.href, channel.number);
  const title = t('player.share.title', tx(channel.name));
  const text = slot ? t('player.share.text', tx(slot.airing.program.title)) : title;
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (err) {
      // The viewer closed the share sheet: nothing else to do.
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(t('common.copied'), { icon: 'link' });
  } catch {
    toast(t('player.share.manual', url), { icon: 'link', duration: 9000 });
  }
}

/** "Ressincronizar": back to the live point now (inside the gesture), then re-measure the clock and re-tune. */
export async function resync(ctx: AppContext): Promise<void> {
  ctx.player.goLive();
  const before = ctx.clock.offset;
  const after = await ctx.clock.sync();
  ctx.player.refresh();
  const delta = (after - before) / 1000;
  if (Math.abs(delta) >= 1) {
    const s = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1, signDisplay: 'always' }).format(
      delta,
    );
    toast(t('player.resync.adjusted', s), { icon: 'check' });
  } else {
    toast(t('player.resync.done'), { icon: 'check' });
  }
}

/** "Ver a grade": leave fullscreen, ask the guide to focus "now", and scroll the page to it. */
export function showGuide(
  ctx: AppContext,
  fs: FullscreenController,
  stage: HTMLElement,
  origin: HTMLElement,
): void {
  if (fs.active) fs.exit();
  ctx.bus.emit('guide:focus-now', {});
  const guide = document.getElementById('guide');
  if (!guide) return;
  requestAnimationFrame(() => {
    // Land below the sticky header (and below the sticky player on phones).
    let offset = document.getElementById('app-header')?.getBoundingClientRect().height ?? 0;
    if (getComputedStyle(stage).position === 'sticky') offset += stage.getBoundingClientRect().height;
    const top = guide.getBoundingClientRect().top + window.scrollY - offset - 8;
    window.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    // Move focus along, unless the guide already focused its own "now" cell.
    if (origin.contains(document.activeElement) || document.activeElement === document.body)
      guide.focus({ preventScroll: true });
  });
}
