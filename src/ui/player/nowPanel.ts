/**
 * The "now" panel (#now-panel): what is on air and the TV controls.
 *
 * One DOM, three layouts (a class on the panel, set from JS so CSS needs no specificity games):
 * - full  (desktop ≥ 1024 px, and TV mode): channel header, program, attribution, progress, next, controls;
 * - strip (phones/tablets): a compact strip under the sticky player — header + contextual actions + a one-line
 *         YouTube attribution — with a disclosure button that expands the full details;
 * - bar   (fullscreen): the strip below the squeezed video, with the clock, Pause and an exit button.
 *
 * Kids mode: attribution is text only (video title, "Vídeo do YouTube", creator), never a link; the one way out is
 * "Assistir no YouTube", which opens only after the parental gate.
 *
 * Static content is rebuilt only when the slot changes; the per-second tick only writes text, one transform
 * and a few attributes.
 */
import { locale, onLangChange, t, tx } from '../../i18n';
import { formatClock } from '../../core/time';
import { storage } from '../../state/store';
import type { LiveSlot } from '../../types';
import { h, setAttr, setText } from '../dom';
import { icon } from '../icons';
import { parentalGate } from '../kids/gate';
import { tunedChannel } from './actions';
import {
  captionsLanguageRow,
  captionsToggle,
  channelButton,
  clockLabel,
  exitFullscreenButton,
  favoriteButton,
  fullscreenButton,
  goLiveButton,
  guideButton,
  muteToggle,
  pauseButton,
  randomButton,
  reportButton,
  resyncButton,
  shareButton,
  sleepButton,
  unmuteButton,
  volumeSlider,
  type PanelDeps,
} from './controls';
import { livePosition, progressRatio, remainingTime, safeHttpUrl, youtubeWatchUrl } from './links';
import { createOsdHead, type OsdHead } from './osd';
import { externalLink, fillTemplate, i18nText, iconButton, srOnly } from './widgets';
import './strings';

export type PanelLayout = 'full' | 'strip' | 'bar';

export interface NowPanel {
  osd: OsdHead;
  /** Per-second update (progress, time left, YouTube link position, clock, sleep countdown). */
  tick(now: number): void;
  readonly layout: PanelLayout;
  /** The strip's details are open (phones). */
  readonly expanded: boolean;
}

const EXPANDED_KEY = 'chiquinhatv:player:expanded';
const NARROW = '(max-width: 1023px)';

export function mountNowPanel(
  d: PanelDeps,
  announce: (text: string) => void,
  onLayoutChange: () => void,
): NowPanel {
  const { ctx, panel, status } = d;
  const { store } = ctx;
  const kids = () => store.get().kids;

  panel.classList.add('now-panel');
  // The panel changes every second: it must not be a live region (announcements go through `announce`).
  panel.removeAttribute('aria-live');
  panel.setAttribute('aria-label', t('player.panel.label'));
  panel.setAttribute('data-i18n-aria-label', 'player.panel.label');

  // ------------------------------------------------------------------ header (OSD slot + actions)

  const osd = createOsdHead(ctx, announce);
  const clock = clockLabel();
  const sleep = sleepButton(d);

  let expanded = storage.read<boolean>(EXPANDED_KEY, false) === true;
  const detailsId = 'now-panel-details';
  const expandBtn = iconButton(
    'chevronDown',
    'player.details.toggle',
    () => setExpanded(!expanded),
    'icon-btn now-panel__icon now-panel__expand now-panel__strip-only',
  );
  expandBtn.setAttribute('aria-controls', detailsId);

  // Fullscreen straight from the strip when it has room (it is always in the expanded details too).
  const stripFullscreen = fullscreenButton(d);
  stripFullscreen.classList.add('now-panel__strip-only', 'now-panel__strip-fs');

  // Pause (fullscreen bar, roomy strips) and "Voltar ao vivo" take each other's place: the focus follows.
  let stripLive: HTMLButtonElement | null = null;
  const compactPause = pauseButton(d, 'compact', () => stripLive);
  stripLive = goLiveButton(d, 'strip', () => compactPause);
  // The media row's Pause/Continue (full panel, expanded strip) receives the focus when the callout's button goes.
  const mediaPause = pauseButton(d, 'media');

  const actions = h(
    'div',
    { class: 'now-panel__actions' },
    favoriteButton(d),
    clock.el,
    compactPause,
    h(
      'span',
      { class: 'now-panel__compact-only now-panel__actions-ctx' },
      stripLive,
      unmuteButton(d, 'strip'),
    ),
    h(
      'span',
      { class: 'now-panel__compact-only now-panel__actions-ch' },
      channelButton(d, -1, 'icon'),
      channelButton(d, 1, 'icon'),
    ),
    stripFullscreen,
    exitFullscreenButton(d),
    expandBtn,
  );
  const head = h('div', { class: 'now-panel__head' }, osd.el, actions);

  // ------------------------------------------------------------------ compact attribution + progress (strip / bar)

  const mini = h('p', { class: 'now-panel__mini now-panel__compact-only' });
  const miniFill = h('span', { class: 'now-panel__mini-fill' });
  const miniBar = h(
    'span',
    { class: 'now-panel__mini-bar now-panel__compact-only', attrs: { 'aria-hidden': 'true' } },
    miniFill,
  );
  let miniLink: HTMLAnchorElement | null = null;

  // ------------------------------------------------------------------ details

  const pausedCallout = h(
    'div',
    { class: 'now-panel__callout now-panel__callout--paused', hidden: true },
    h('p', { class: 'now-panel__callout-text', text: '' }),
    goLiveButton(d, 'callout', () => mediaPause),
  );
  const pausedText = pausedCallout.firstElementChild as HTMLElement;
  const callouts = h(
    'div',
    { class: 'now-panel__callouts now-panel__full-only' },
    pausedCallout,
    unmuteButton(d, 'big'),
  );

  const title = h('h2', { class: 'now-panel__title' });
  const liveOnYt = h('span', { class: 'badge badge--live now-panel__ytlive', hidden: true });
  const episode = h(
    'p',
    { class: 'now-panel__episode' },
    liveOnYt,
    h('span', { class: 'now-panel__episode-text' }),
  );
  const episodeText = episode.lastElementChild as HTMLElement;
  const standIn = h('p', { class: 'now-panel__standin', hidden: true }, icon('info'), h('span'));
  const credit = h('p', { class: 'now-panel__credit' });
  const watch = h(
    'a',
    {
      class: 'btn btn--outline btn--sm now-panel__watch',
      attrs: { target: '_blank', rel: 'noopener', 'data-adult': '' },
    },
    icon('external'),
    h('span', { dataset: { i18n: 'player.watchYt' }, text: t('player.watchYt') }),
    srOnly(` ${t('player.newTab')}`),
  );
  // Kids mode: no outbound link; the same action behind the parental gate (the full YouTube is one adult step away).
  const watchKids = h(
    'button',
    {
      class: 'btn btn--outline btn--sm now-panel__watch now-panel__watch--kids',
      type: 'button',
      attrs: { title: t('player.watchYt.kids'), 'data-i18n-title': 'player.watchYt.kids' },
      on: { click: () => openWatchForAdults() },
    },
    icon('lock'),
    i18nText('player.watchYt'),
    ' ',
    srOnly(t('player.watchYt.kids'), 'player.watchYt.kids'),
  );
  watchKids.hidden = true;
  const program = h(
    'section',
    { class: 'now-panel__program', attrs: { 'aria-labelledby': 'now-panel-title' } },
    title,
    episode,
    standIn,
    credit,
    watch,
    watchKids,
  );
  title.id = 'now-panel-title';

  const barFill = h('span', { class: 'now-panel__bar-fill' });
  const bar = h(
    'div',
    {
      class: 'now-panel__bar',
      attrs: {
        role: 'progressbar',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-label': t('player.progress'),
        'data-i18n-aria-label': 'player.progress',
      },
    },
    barFill,
  );
  const startTime = h('span', { class: 'now-panel__start' });
  const endTime = h('span', { class: 'now-panel__end' });
  const progress = h(
    'div',
    { class: 'now-panel__progress' },
    bar,
    h('p', { class: 'now-panel__times' }, startTime, endTime),
  );
  const next = h('p', { class: 'now-panel__next' });

  const controls = h(
    'div',
    {
      class: 'now-panel__controls',
      attrs: { role: 'group', 'aria-label': t('player.controls'), 'data-i18n-aria-label': 'player.controls' },
    },
    h(
      'div',
      { class: 'now-panel__row now-panel__row--media' },
      mediaPause,
      muteToggle(d),
      volumeSlider(d),
      captionsToggle(d),
      fullscreenButton(d),
    ),
    captionsLanguageRow(d),
    h(
      'div',
      { class: 'now-panel__row now-panel__row--channels' },
      channelButton(d, -1, 'label'),
      randomButton(d),
      channelButton(d, 1, 'label'),
      guideButton(d),
    ),
    h(
      'div',
      {
        class: 'now-panel__tools',
        attrs: {
          role: 'group',
          'aria-label': t('player.tools'),
          'data-i18n-aria-label': 'player.tools',
          'data-adult': '',
        },
      },
      shareButton(d),
      sleep.el,
      reportButton(d),
      resyncButton(d),
    ),
  );

  const details = h(
    'div',
    { class: 'now-panel__details', id: detailsId },
    callouts,
    program,
    progress,
    next,
    controls,
  );

  panel.replaceChildren(head, mini, miniBar, details);

  // ------------------------------------------------------------------ layout

  const narrow = matchMedia(NARROW);
  let layout: PanelLayout = 'full';

  function computeLayout(): PanelLayout {
    if (d.fs.active) return 'bar';
    if (narrow.matches && !document.documentElement.classList.contains('tv')) return 'strip';
    return 'full';
  }

  function setLayoutClasses(): void {
    layout = computeLayout();
    for (const mode of ['full', 'strip', 'bar'] as const)
      panel.classList.toggle(`now-panel--${mode}`, layout === mode);
    panel.classList.toggle('now-panel--compact', layout !== 'full');
    panel.classList.toggle('now-panel--expanded', layout === 'strip' && expanded);
    setAttr(expandBtn, 'aria-expanded', String(expanded));
  }

  /** Layout changed after mount: tell the owner (sticky player, published heights). */
  function applyLayout(): void {
    setLayoutClasses();
    onLayoutChange();
  }

  function setExpanded(value: boolean): void {
    expanded = value;
    storage.write(EXPANDED_KEY, value);
    applyLayout();
  }

  narrow.addEventListener('change', applyLayout);
  d.fs.subscribe(applyLayout);
  store.select((s) => s.tvMode, applyLayout);

  // ------------------------------------------------------------------ slot → static content

  let slot: LiveSlot | null = null;

  function renderCredit(target: HTMLElement, s: LiveSlot): void {
    const creator = s.airing.program.creator;
    const creatorUrl = safeHttpUrl(s.airing.program.creatorUrl);
    const by: (Node | string)[] = [];
    if (creator)
      by.push(
        ' · ',
        kids() || !creatorUrl
          ? h('span', { class: 'now-panel__creator', text: creator })
          : externalLink(creatorUrl, creator, 'now-panel__creator'),
      );
    target.replaceChildren(h('span', { class: 'now-panel__yt-label', text: t('player.ytVideo') }), ...by);
  }

  function renderMini(s: LiveSlot | null): void {
    miniLink = null;
    if (!s) {
      mini.replaceChildren();
      return;
    }
    const creator = s.airing.program.creator;
    if (kids()) {
      // Kids: attribution as text only (no outbound link): the video's title, then "Vídeo do YouTube · creator",
      // each on its own line so a long title never pushes the attribution out of view.
      mini.replaceChildren(
        h(
          'span',
          { class: 'now-panel__mini-text' },
          h('span', { class: 'now-panel__mini-kids-title', text: s.episode.title }),
          h('span', {
            class: 'now-panel__mini-kids-by',
            text: `${t('player.ytVideo')}${creator ? ` · ${creator}` : ''}`,
          }),
        ),
      );
      return;
    }
    miniLink = h(
      'a',
      { class: 'now-panel__mini-link', attrs: { target: '_blank', rel: 'noopener' } },
      icon('external'),
      h('span', { class: 'now-panel__mini-yt', text: 'YouTube' }),
      h('span', { class: 'now-panel__mini-title', text: s.episode.title }),
      creator ? h('span', { class: 'now-panel__mini-by', text: ` · ${creator}` }) : null,
      srOnly(` — ${t('player.watchYt')} ${t('player.newTab')}`),
    );
    mini.replaceChildren(miniLink);
  }

  function renderSlot(): void {
    slot = ctx.player.slot;
    const channel = slot?.channel ?? tunedChannel(ctx);
    osd.setChannel(channel, slot);
    panel.classList.toggle('now-panel--empty', !slot);
    renderMini(slot);

    if (!slot) {
      setText(title, '');
      setText(episodeText, '');
      liveOnYt.hidden = true;
      standIn.hidden = true;
      credit.replaceChildren();
      watch.hidden = true;
      watchKids.hidden = true;
      progress.hidden = true;
      next.hidden = true;
      return;
    }

    const live = !!slot.episode.live;
    setText(title, tx(slot.airing.program.title));
    setText(episodeText, slot.episode.title);
    liveOnYt.hidden = !live;
    setText(liveOnYt, t('player.liveOnYt'));
    standIn.hidden = !slot.replaced;
    setText(standIn.lastElementChild as HTMLElement, t('player.standIn'));
    renderCredit(credit, slot);
    watch.hidden = kids();
    watchKids.hidden = !kids();
    progress.hidden = false;
    setText(startTime, formatClock(slot.airing.start, locale()));

    const following = slot.nextAiring;
    next.hidden = !following;
    if (following) {
      next.replaceChildren(
        ...fillTemplate(t('player.next'), {
          program: h('strong', { text: tx(following.program.title) }),
          time: h('span', { class: 'now-panel__next-time', text: formatClock(following.start, locale()) }),
        }),
      );
    }
    tick(ctx.now());
  }

  // ------------------------------------------------------------------ status

  function renderStatus(): void {
    const s = status.get();
    osd.setStatus(s);
    panel.dataset.status = s;
    pausedCallout.hidden = s !== 'paused';
    setText(pausedText, t('player.paused.hint'));
  }

  // ------------------------------------------------------------------ tick

  let lastRatio = -1;
  function setProgress(ratio: number): void {
    if (Math.abs(ratio - lastRatio) < 0.0005) return;
    lastRatio = ratio;
    const transform = `scaleX(${ratio.toFixed(4)})`;
    barFill.style.transform = transform;
    miniFill.style.transform = transform;
  }

  function tick(now: number): void {
    clock.tick(now);
    sleep.tick(now);
    const s = ctx.player.slot ?? slot;
    if (!s) return;

    const ratio = progressRatio(s.airing.start, s.airing.end, now);
    setProgress(ratio);
    setAttr(bar, 'aria-valuenow', String(Math.round(ratio * 100)));

    const rem = remainingTime(s.airing.end, now);
    const left = rem.underAMinute ? t('player.left.underAMinute') : t('player.left', rem.hours, rem.minutes);
    const end = `${t('player.endsAt', formatClock(s.airing.end, locale()))} · ${left}`;
    setText(endTime, end);
    setAttr(bar, 'aria-valuetext', end);

    // Kids mode: the (hidden) link carries no address at all; "Assistir no YouTube" goes through the gate there.
    const href = kids() ? null : watchHref(s, now);
    setAttr(watch, 'href', href);
    if (miniLink) setAttr(miniLink, 'href', href);
  }

  /** "Assistir no YouTube" opens the video at the second the TV shows (or where the viewer paused). */
  function watchHref(s: LiveSlot, now: number): string {
    const seconds = s.episode.live
      ? null
      : status.get() === 'paused'
        ? ctx.player.currentTime()
        : livePosition(s, now);
    return youtubeWatchUrl(s.episode.id, seconds);
  }

  /** Kids mode: the YouTube video opens in a new tab only after a grown-up solved the parental gate. */
  function openWatchForAdults(): void {
    const s = ctx.player.slot ?? slot;
    if (!s || !kids()) return;
    // Taken now: the gate's sheet stops the player (standby), which would lose the paused position.
    const href = watchHref(s, ctx.now());
    void parentalGate(ctx).then((passed) => {
      if (passed) window.open(href, '_blank', 'noopener');
    });
  }

  // Refresh the link right before it is followed (the tick may be up to a second old).
  const freshen = () => tick(ctx.now());
  watch.addEventListener('pointerdown', freshen);
  watch.addEventListener('focus', freshen);
  mini.addEventListener('pointerdown', freshen);

  // ------------------------------------------------------------------ wiring

  ctx.bus.on('slot:changed', renderSlot);
  ctx.bus.on('grade:changed', renderSlot);
  store.select((s) => s.kids, renderSlot);
  store.select((s) => s.channelId, renderSlot);
  status.subscribe(renderStatus);
  onLangChange(() => {
    // Rebuilt texts that carry no data-i18n key (dynamic or mixed with data).
    renderSlot();
    renderStatus();
    watch.lastElementChild!.textContent = ` ${t('player.newTab')}`;
  });

  setLayoutClasses();
  renderStatus();
  renderSlot();

  return {
    osd,
    tick,
    get layout() {
      return layout;
    },
    get expanded() {
      return expanded && layout === 'strip';
    },
  };
}
