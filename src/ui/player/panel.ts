/**
 * Player area: the screen (`#screen`, where the engine puts the YouTube iframe) and the "now" panel beside/below it.
 *
 *   panel.ts       mount + wiring (this file)
 *   screens.ts     own screens inside #screen (consent, TV off, bedtime, errors…) — only while the player is stopped
 *   nowPanel.ts    what is on air + controls (full / strip / fullscreen-bar layouts)
 *   osd.ts         channel banner and typed digits, in the panel header (never over the player)
 *   controls.ts    self-updating buttons · actions.ts what they do
 *   fullscreen.ts  squeeze-back fullscreen of #stage (+ iOS pseudo-fullscreen)
 *   sleepTimer.ts  sleep timer menu and enforcement · report.ts "report a problem"
 *   hint.ts        first-visit keyboard tip, right after #stage (below the player, never over it)
 *   links.ts / state.ts / hintLogic.ts  pure logic (unit-tested)
 *
 * Layout extras published for other modules: `--player-sticky-h` on <html> = height of the player that sticks
 * under the header on phones (0px otherwise), so sticky elements of the guide can sit below it.
 */
import type { AppContext } from '../../app/context';
import { onSheetsChanged } from '../overlay';
import { createFullscreen } from './fullscreen';
import { mountHint } from './hint';
import { mountNowPanel } from './nowPanel';
import { mountScreens } from './screens';
import { mountSleepTimer } from './sleepTimer';
import { allowsSticky } from './state';
import { watchStatus } from './status';
import { createAnnouncer } from './widgets';
import './player.css';
import './strings';

export { toggleFullscreen, isPlayerFullscreen } from './fullscreen';

export function mountPlayerPanel(screen: HTMLElement, panel: HTMLElement, ctx: AppContext): void {
  const stage = screen.closest<HTMLElement>('.stage') ?? screen.parentElement ?? screen;
  stage.classList.add('player-stage');
  screen.classList.add('player-screen');

  const status = watchStatus(screen);
  // Events arrive synchronously; the MutationObserver is the safety net for statuses set directly on #screen.
  ctx.bus.on('player:status', () => status.sync());

  const fs = createFullscreen(stage);
  const announcer = createAnnouncer();
  const screens = mountScreens(screen, { ctx, status, announce: announcer.say });

  // ------------------------------------------------------------------ sticky player on phones

  const root = document.documentElement;
  let publishedHeight = '';
  function publishStickyHeight(): void {
    const sticky = getComputedStyle(stage).position === 'sticky';
    const value = sticky ? `${Math.round(stage.getBoundingClientRect().height)}px` : '0px';
    if (value === publishedHeight) return;
    publishedHeight = value;
    root.style.setProperty('--player-sticky-h', value);
  }

  // Called by the panel only after mount (layout changes), so `nowPanel` is always initialized here.
  const nowPanel = mountNowPanel({ ctx, status, fs, stage, panel }, announcer.say, () => updateSticky());
  panel.append(announcer.el);
  mountHint(ctx, stage);

  function updateSticky(): void {
    // Only video-like states stick (tall own screens such as the consent card scroll away), only with the compact
    // strip (TV mode on a narrow window keeps the full panel under the player: far too tall to stick), and never
    // while the strip details are expanded or the stage is in fullscreen.
    stage.classList.toggle(
      'player-stage--sticky',
      allowsSticky(status.get()) && nowPanel.layout === 'strip' && !nowPanel.expanded && !fs.active,
    );
    publishStickyHeight();
  }

  status.subscribe(updateSticky);
  if ('ResizeObserver' in window) new ResizeObserver(publishStickyHeight).observe(stage);
  matchMedia('(orientation: portrait)').addEventListener('change', publishStickyHeight);
  updateSticky();

  // ------------------------------------------------------------------ OSD: banner on zap / Info, typed digits

  const { osd } = nowPanel;
  let pendingBanner: string | null = null;
  ctx.store.select(
    (s) => s.channelId,
    (id) => {
      if (!id) return;
      // The engine resolves the new slot synchronously when the channel changes (its listener runs first);
      // a channel with nothing on air still gets its banner. Otherwise wait for the slot.
      const slot = ctx.player.slot;
      pendingBanner = slot && slot.channel.id !== id ? id : null;
      if (!pendingBanner) osd.banner(slot);
    },
  );
  ctx.bus.on('slot:changed', ({ slot }) => {
    if (!pendingBanner || slot?.channel.id !== pendingBanner) return;
    pendingBanner = null;
    osd.banner(slot);
  });
  ctx.bus.on('osd:info', () => osd.banner(ctx.player.slot));
  ctx.bus.on('remote:digits', ({ digits }) => osd.digits(digits));

  // ------------------------------------------------------------------ sheets, sleep timer, clock

  // Sheets are attached to <body>: invisible inside the browser's fullscreen, so leave it when one opens.
  onSheetsChanged((open) => {
    if (open && fs.isNative) fs.exit();
  });

  mountSleepTimer(ctx);

  ctx.bus.on('tick', ({ now: t }) => {
    screens.tick(t);
    nowPanel.tick(t);
  });
}
