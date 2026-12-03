/**
 * Entry point: builds the context, mounts every UI module, loads the grade, starts the clock and the player.
 */
import './styles/tokens.css';
import './styles/base.css';

import { onFirstActivation } from './app/activation';
import { createBurstNotice } from './app/burst';
import { createContext, defaultChannelId, type AppContext } from './app/context';
import { applyI18n, registerStrings, setLang, t, tx } from './i18n';
import { LivePlayer } from './player/livePlayer';
import { registerPwa } from './pwa';
import { mountBuilder } from './ui/builder/builder';
import { $, h, replace } from './ui/dom';
import { mountGuide } from './ui/guide/guide';
import { mountHeader } from './ui/header/header';
import { icon } from './ui/icons';
import { mountKids } from './ui/kids/kids';
import { onSheetsChanged, toast } from './ui/overlay';
import { mountPlayerPanel } from './ui/player/panel';
import { bindPrint } from './ui/print/host';
import { mountSettings } from './ui/settings/settings';
import { mountTv } from './ui/tv/tv';

registerStrings({
  pt: {
    'a11y.skipToGuide': 'Pular para a grade',
    'boot.error': 'Não foi possível carregar a programação.',
    'boot.errorHint': 'Verifique sua conexão e tente de novo.',
    'player.skipped': 'Um vídeo indisponível foi pulado.',
    'player.skippedMore': (n: number) =>
      n === 1 ? 'Mais um vídeo indisponível foi pulado.' : `Mais ${n} vídeos indisponíveis foram pulados.`,
  },
  en: {
    'a11y.skipToGuide': 'Skip to the guide',
    'boot.error': 'Could not load the schedule.',
    'boot.errorHint': 'Check your connection and try again.',
    'player.skipped': 'An unavailable video was skipped.',
    'player.skippedMore': (n: number) =>
      n === 1 ? 'One more unavailable video was skipped.' : `${n} more unavailable videos were skipped.`,
  },
});

/** At most one "video skipped" toast per this many ms. */
const SKIPPED_TOAST_GAP = 10_000;
/** The clock is re-measured this often, and when the tab comes back after at least the gap (ms). */
const CLOCK_RESYNC_INTERVAL = 30 * 60_000;
const CLOCK_RESYNC_MIN_GAP = 10 * 60_000;
/** A flapping connection re-measures at most this often (ms). */
const CLOCK_ONLINE_MIN_GAP = 60_000;
/** grade.json changes with every deploy: looked for this often, and when the tab comes back after the gap (ms). */
const GRADE_REFRESH_INTERVAL = 3 * 60 * 60_000;
const GRADE_REFRESH_MIN_GAP = 30 * 60_000;

function applyTheme(theme: 'auto' | 'light' | 'dark'): void {
  const root = document.documentElement;
  if (theme === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

/** Channel requested by the URL: ?canal=101 (number) or ?canal=chiquinha-kids (id). */
function channelFromUrl(ctx: AppContext): string | undefined {
  const q = new URLSearchParams(location.search).get('canal') ?? new URLSearchParams(location.search).get('channel');
  if (!q) return undefined;
  const byNumber = /^\d+$/.test(q) ? ctx.grade.channelByNumber(Number(q)) : undefined;
  return (byNumber ?? ctx.grade.channel(q))?.id;
}

function syncUrl(ctx: AppContext): void {
  const s = ctx.store.get();
  const channel = s.channelId ? ctx.grade.channel(s.channelId) : undefined;
  try {
    const url = new URL(location.href);
    if (channel) url.searchParams.set('canal', String(channel.number));
    url.searchParams.delete('channel');
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  } catch {}
}

function updateTitle(ctx: AppContext): void {
  const slot = ctx.player.slot;
  document.title = slot ? `${tx(slot.airing.program.title)} · ${tx(slot.channel.name)} — ChiquinhaTV` : 'ChiquinhaTV';
}

async function boot(): Promise<void> {
  const base = createContext();
  const ctx = base as AppContext;
  const { store, bus } = ctx;

  setLang(store.get().lang);
  applyTheme(store.get().theme);
  store.select((s) => s.lang, (lang) => {
    setLang(lang);
    applyI18n();
  });
  store.select((s) => s.theme, applyTheme);

  // The player object exists from the start (modules subscribe to it); the YouTube iframe loads later.
  const screen = $('#screen');
  ctx.player = new LivePlayer(screen, {
    store,
    bus,
    failed: ctx.failed,
    channel: (id) => ctx.grade.channel(id),
    programs: () => ctx.grade.programs(),
    now: ctx.now,
  });

  // A modal sheet covers the player: stop and hide the video meanwhile, re-tune live when it closes.
  onSheetsChanged((open) => (open ? ctx.player.suspend('sheet') : ctx.player.resume('sheet')));
  // printAgenda() (guide, detail sheet, kids parent menu) reads the grade, the clock and the bedtime settings.
  bindPrint(ctx);

  // Order matters: kids mode reads ?modo=kids and the builder restores the viewer's channels before tuning.
  mountKids(ctx);
  mountBuilder(ctx);
  mountHeader($('#app-header'), ctx);
  mountPlayerPanel(screen, $('#now-panel'), ctx);
  mountGuide($('#guide'), ctx);
  mountSettings($('#site-footer'), ctx);
  mountTv(ctx);
  registerPwa(ctx);
  applyI18n();

  // html.kids / html.tv follow the store from here on. Until now they are what theme-init.js (saved prefs, ?modo=kids,
  // ?tv=1) and kids/index.html set before the first paint; mountKids and mountTv have just applied the URL
  // (/kids/, ?modo=kids, ?tv=1) to the store, so the first sync confirms those classes instead of flashing them off.
  store.select((s) => s.kids, (on) => document.documentElement.classList.toggle('kids', on), { immediate: true });
  store.select((s) => s.tvMode, (on) => document.documentElement.classList.toggle('tv', on), { immediate: true });

  try {
    await ctx.grade.load();
  } catch (err) {
    console.error(err);
    showBootError(() => location.reload());
    return;
  }

  const fromUrl = channelFromUrl(ctx);
  const saved = store.get().channelId;
  const savedOk = saved && ctx.grade.channel(saved) && ctx.canTune(ctx.grade.channel(saved)!);
  const first = (fromUrl && ctx.canTune(ctx.grade.channel(fromUrl)!) ? fromUrl : undefined) ?? (savedOk ? saved : defaultChannelId(ctx));
  if (first) store.set({ channelId: first });

  store.select((s) => s.channelId, () => syncUrl(ctx), { immediate: true });
  bus.on('slot:changed', () => updateTitle(ctx));
  // A playlist that went private makes the engine skip video after video: one toast, then one summary per 10 s.
  bus.on(
    'player:skipped',
    createBurstNotice({
      gap: SKIPPED_TOAST_GAP,
      show: (count, summary) => toast(summary ? t('player.skippedMore', count) : t('player.skipped'), { icon: 'info' }),
    }),
  );
  bus.on('toast', ({ message, icon, action }) => toast(message, { icon, action }));
  bus.on('grade:changed', () => {
    // A newer grade (deploy) or a viewer channel removed in another window may have taken the tuned channel away.
    const id = store.get().channelId;
    if (id && !ctx.grade.channel(id)) {
      const fallback = defaultChannelId(ctx);
      if (fallback) ctx.tune(fallback);
    }
    ctx.player.refresh();
  });

  // The first real user activation unlocks sound (browser autoplay policy).
  onFirstActivation(window, () => store.set({ hadGesture: true }));

  // The clock is corrected in the background; the player re-syncs when the offset changes.
  const syncClock = (minGap?: number) => {
    const before = ctx.clock.offset;
    void ctx.clock.sync({ minGap }).then((after) => {
      if (after !== before) ctx.player.refresh();
    });
  };

  // The clock. One tick per second while visible; catch up immediately when the tab comes back.
  const tick = () => {
    // A step of the device clock (NTP after boot, the viewer fixing the time) would shift every channel.
    const offset = ctx.clock.offset;
    if (ctx.clock.check()) syncClock();
    if (document.hidden) return;
    if (ctx.clock.offset !== offset) ctx.player.refresh();
    const now = ctx.now();
    ctx.player.tick();
    bus.emit('tick', { now });
  };
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      ctx.player.refresh();
      tick();
      syncClock(CLOCK_RESYNC_MIN_GAP);
      void ctx.grade.refresh({ minGap: GRADE_REFRESH_MIN_GAP });
    }
  });
  tick();
  syncClock();

  // Long sessions (a TV, a kiosk) keep agreeing with everyone else: the clock and the grade are checked again
  // from time to time, and when the connection comes back. A failed check keeps what is there.
  // Hidden tabs skip the timers: they check when they come back (visibilitychange above).
  setInterval(() => {
    if (!document.hidden) syncClock();
  }, CLOCK_RESYNC_INTERVAL);
  setInterval(() => {
    if (!document.hidden) void ctx.grade.refresh();
  }, GRADE_REFRESH_INTERVAL);
  window.addEventListener('online', () => {
    syncClock(CLOCK_ONLINE_MIN_GAP);
    void ctx.grade.refresh({ minGap: GRADE_REFRESH_MIN_GAP });
  });

  // The YouTube player is created only after the first-run consent (privacy policy + YouTube Terms).
  const startPlayer = async () => {
    try {
      await ctx.player.init();
    } catch (err) {
      // The engine already shows the error screen (or keeps the "TV off" one if it is off).
      console.error(err);
    }
  };
  if (store.get().consented) void startPlayer();
  else store.select((s) => s.consented, (ok) => ok && void startPlayer());
}

function showBootError(retry: () => void): void {
  const guide = $('#guide');
  replace(
    guide,
    h(
      'div',
      { class: 'card boot-error', style: { padding: '32px', display: 'grid', gap: '12px', 'justify-items': 'start' } },
      icon('alert'),
      h('strong', { text: t('boot.error') }),
      h('p', { class: 'muted', text: t('boot.errorHint') }),
      h('button', { class: 'btn btn--primary', text: t('common.retry'), on: { click: retry } }),
    ),
  );
}

void boot();
