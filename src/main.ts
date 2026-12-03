/**
 * Entry point: builds the context, mounts every UI module, loads the grade, starts the clock and the player.
 */
import './styles/tokens.css';
import './styles/base.css';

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
  bus.on('grade:changed', () => ctx.player.refresh());

  // First gesture unlocks sound (browser autoplay policy).
  const unlock = () => {
    store.set({ hadGesture: true });
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);

  // The clock. One tick per second while visible; catch up immediately when the tab comes back.
  const tick = () => {
    if (document.hidden) return;
    const now = ctx.now();
    ctx.player.tick();
    bus.emit('tick', { now });
  };
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      ctx.player.refresh();
      tick();
    }
  });
  tick();

  // The clock is corrected in the background; the player re-syncs when the offset changes.
  void ctx.clock.sync().then((offset) => {
    if (offset) ctx.player.refresh();
  });

  // The YouTube player is created only after the first-run consent (privacy policy + YouTube Terms).
  const startPlayer = async () => {
    try {
      await ctx.player.init();
    } catch (err) {
      console.error(err);
      screen.dataset.status = 'error';
      bus.emit('player:status', { status: 'error', slot: ctx.player.slot });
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
