/**
 * Own screens drawn inside `#screen`, as siblings of the engine's `.screen__iframe`.
 *
 * YouTube rule: they exist only while the player is stopped or not created
 * (consent · off · blocked · error · config-error · idle · standby · intermission, and "tuning" before the
 * player exists). In those states CSS hides the iframe (visibility: hidden); in every other state CSS removes
 * these screens, so nothing can ever be drawn over a visible player — even for the instant before JS re-renders.
 *
 * Kids mode: no outbound links on these screens (attribution is text: video title, "Vídeo do YouTube", creator);
 * the grown-up's way out is the parental gate ("Sou um adulto").
 *
 * Focus: when the focused button goes away with its screen ("Ligar a TV" → loading → video), the focus moves to
 * #screen itself (tabindex=-1), never to <body>, so screen readers keep their place and the keys keep working.
 */
import type { AppContext } from '../../app/context';
import { appUrl } from '../../app/paths';
import { CONFIG } from '../../config';
import { airingTimeline } from '../../core/schedule';
import { getLang, onLangChange, t, tx } from '../../i18n';
import type { Channel, Episode, LiveSlot, Program } from '../../types';
import { h, setText } from '../dom';
import { icon } from '../icons';
import { privacyAccess } from '../settings/policyLinks';
import { goLive, powerOnAndPlay, tunedChannel } from './actions';
import {
  countdown,
  GOOGLE_PRIVACY_URL,
  livePosition,
  repoFileUrl,
  YT_TERMS_URL,
  youtubeWatchUrl,
} from './links';
import { colorBars, nightScene, restScene } from './scenes';
import { screenFor, type ScreenKind } from './state';
import type { StatusSource } from './status';
import { externalLink, fillTemplate, thumbnail } from './widgets';
import './strings';

export interface ScreensDeps {
  ctx: AppContext;
  status: StatusSource;
  announce(text: string): void;
}

export interface Screens {
  /** Re-evaluate which screen to show (cheap when nothing changed). */
  render(): void;
  tick(now: number): void;
}

interface View {
  el: HTMLElement;
  /** Main action, focused for keyboard/remote users. */
  focus?: HTMLElement;
  /** Spoken once when the screen appears. */
  announce?: string;
  tick?: (now: number) => void;
}

const TITLE_ID = 'player-own-title';

function slotKey(slot: LiveSlot | null): string {
  return slot
    ? `${slot.channel.id}|${slot.airing.start}|${slot.episodeStart}|${slot.episode.id}|${slot.nextAiring?.start ?? ''}`
    : '-';
}

export function mountScreens(screen: HTMLElement, deps: ScreensDeps): Screens {
  const { ctx, status } = deps;
  const { store } = ctx;
  const host = h('div', { class: 'player-own', hidden: true });
  screen.append(host);

  let currentKind: ScreenKind | null = null;
  let currentKey = '';
  let ticker: ((now: number) => void) | null = null;

  // ------------------------------------------------------------------ building blocks

  const title = (text: string, className = '') =>
    h('h2', { class: `player-own__title ${className}`.trim(), id: TITLE_ID, text });
  const text = (value: string, className = 'player-own__text') => h('p', { class: className, text: value });
  const eyebrow = (value: string) => h('p', { class: 'player-own__eyebrow', text: value });
  const card = (...children: (Node | null | false)[]) =>
    h('section', { class: 'player-own__card', attrs: { 'aria-labelledby': TITLE_ID } }, ...children);
  const button = (
    className: string,
    iconName: Parameters<typeof icon>[0] | null,
    label: string,
    onClick: () => void,
  ) =>
    h(
      'button',
      { class: className, type: 'button', on: { click: onClick } },
      iconName ? icon(iconName) : null,
      h('span', { text: label }),
    );
  const kids = () => store.get().kids;

  /** Channel identity line: number tile + name (+ program). */
  function channelLine(channel: Channel | undefined, program?: Program): HTMLElement | null {
    if (!channel) return null;
    return h(
      'p',
      { class: 'player-own__channel' },
      h('span', { class: 'player-tile', attrs: { 'aria-hidden': 'true' }, text: String(channel.number) }),
      h('span', { class: 'player-own__channel-name', text: tx(channel.name) }),
      program ? h('span', { class: 'player-own__channel-prog', text: tx(program.title) }) : null,
    );
  }

  /** "Vídeo do YouTube · <creator>" (required attribution next to any YouTube title or thumbnail). */
  function attribution(program: Program | undefined): HTMLElement {
    const creator = program?.creator;
    return h('p', { class: 'player-own__credit' }, t('player.ytVideo'), creator ? ` · ${creator}` : '');
  }

  /** What comes next: the program now on air (kids "tap to continue") or the next item after an early end. */
  function upNext(
    slot: LiveSlot,
    kind: 'hold' | 'intermission',
  ): { program: Program; episode: Episode | undefined; at: number } {
    if (kind === 'hold')
      return { program: slot.airing.program, episode: slot.episode, at: slot.episodeStart };
    if (slot.nextEpisode)
      return { program: slot.airing.program, episode: slot.nextEpisode.episode, at: slot.nextEpisode.start };
    const next = slot.nextAiring;
    if (next) {
      const first = airingTimeline(slot.channel, ctx.grade.programs(), next, 1)[0]?.episode;
      return { program: next.program, episode: first, at: next.start };
    }
    return { program: slot.airing.program, episode: undefined, at: slot.episodeEnd };
  }

  // ------------------------------------------------------------------ views

  function consentView(): View {
    const forKids = kids();
    const cta = button('btn btn--primary btn--lg player-own__cta', 'power', t('player.consent.button'), () =>
      store.set({ consented: true, hadGesture: true }),
    );
    // Kids mode (same rule as the privacy sheet): the documents are named in plain text, and their links open only
    // past the parental gate, from the privacy summary ("Ver os documentos").
    const direct = privacyAccess(forKids) === 'direct';
    const doc = (url: string, label: string) =>
      direct ? externalLink(url, label) : h('strong', { class: 'player-own__doc', text: label });
    const legal = h(
      'p',
      { class: 'player-own__legal' },
      fillTemplate(t(forKids ? 'player.consent.kidsLegal' : 'player.consent.legal'), {
        yt: doc(YT_TERMS_URL, t('player.consent.ytTerms')),
        privacy: doc(appUrl('privacidade.html'), t('player.consent.privacy')),
        google: doc(GOOGLE_PRIVACY_URL, t('player.consent.google')),
      }),
    );
    const docs = direct
      ? null
      : button('btn btn--ghost btn--sm player-own__adult', 'lock', t('player.consent.kidsDocs'), () =>
          ctx.bus.emit('ui:open', { sheet: 'privacy' }),
        );
    return {
      el: card(
        h('img', {
          class: 'player-own__logo',
          src: appUrl('icons/logo.svg'),
          alt: '',
          width: 72,
          height: 72,
        }),
        forKids ? eyebrow(t('player.consent.kidsEyebrow')) : null,
        title(t('player.consent.title')),
        text(t(forKids ? 'player.consent.kidsPitch' : 'player.consent.pitch')),
        forKids ? null : text(t('player.consent.linear'), 'player-own__note'),
        cta,
        legal,
        docs,
      ),
      focus: cta,
    };
  }

  function loadingView(): View {
    const channel = tunedChannel(ctx);
    return {
      el: card(
        h('span', { class: 'spinner player-own__spinner', attrs: { 'aria-hidden': 'true' } }),
        channel
          ? h('span', {
              class: 'player-tile player-tile--lg',
              attrs: { 'aria-hidden': 'true' },
              text: String(channel.number),
            })
          : null,
        title(
          channel ? t('player.loading.channel', channel.number) : t('player.loading'),
          'player-own__title--sm',
        ),
        channel ? text(tx(channel.name), 'player-own__text player-own__text--dim') : null,
      ),
    };
  }

  function offView(): View {
    const reason = ctx.player.offReason;
    const cta = button('btn btn--primary btn--lg player-own__cta', 'power', t('player.off.button'), () =>
      powerOnAndPlay(ctx),
    );
    return {
      el: card(
        h('span', { class: 'player-own__halo' }, icon('power')),
        title(t('player.off.title')),
        text(t(reason === 'sleep' ? 'player.off.sleep' : 'player.off.manual')),
        cta,
      ),
      focus: cta,
      announce: t('player.off.title'),
    };
  }

  function holdView(): View {
    const slot = ctx.player.slot;
    const next = slot ? upNext(slot, 'hold') : null;
    const cta = button(
      'btn btn--primary player-own__cta player-own__cta--xl',
      'play',
      t('player.hold.button'),
      () => powerOnAndPlay(ctx),
    );
    return {
      el: card(
        eyebrow(t('player.hold.eyebrow')),
        next?.episode ? thumbnail(next.episode.id, 'player-own__thumb') : null,
        title(next ? tx(next.program.title) : t('player.hold.button'), 'player-own__title--friendly'),
        // The video's own title next to its thumbnail (YouTube attribution, text only in kids mode).
        next?.episode ? text(next.episode.title, 'player-own__text player-own__text--dim') : null,
        next ? attribution(next.program) : null,
        cta,
      ),
      focus: cta,
      announce: next ? `${t('player.hold.eyebrow')}: ${tx(next.program.title)}` : t('player.hold.button'),
    };
  }

  function adultButton(): HTMLButtonElement {
    return button('btn btn--ghost btn--sm player-own__adult', 'lock', t('player.adult'), () =>
      ctx.bus.emit('ui:open', { sheet: 'parental' }),
    );
  }

  function bedtimeView(): View {
    const wake = store.get().bedtime.wakeAt;
    const adult = adultButton();
    return {
      el: h(
        'div',
        { class: 'player-own__split' },
        nightScene(),
        card(
          title(t('player.bedtime.title'), 'player-own__title--friendly'),
          text(t('player.bedtime.rest')),
          text(t('player.bedtime.wake', wake), 'player-own__text player-own__text--strong'),
          adult,
        ),
      ),
      focus: adult,
      announce: `${t('player.bedtime.title')} ${t('player.bedtime.wake', wake)}`,
    };
  }

  function limitView(): View {
    const adult = adultButton();
    return {
      el: h(
        'div',
        { class: 'player-own__split' },
        restScene(),
        card(
          title(t('player.limit.title'), 'player-own__title--friendly'),
          text(t('player.limit.back'), 'player-own__text player-own__text--strong'),
          text(t('player.limit.idea')),
          adult,
        ),
      ),
      focus: adult,
      announce: `${t('player.limit.title')}. ${t('player.limit.back')}.`,
    };
  }

  function blockedView(): View {
    const slot = ctx.player.slot;
    const tap = h(
      'button',
      { class: 'player-own__tap', type: 'button', on: { click: () => goLive(ctx) } },
      h('span', { class: 'player-own__tap-circle' }, icon('play')),
      h('span', { class: 'player-own__tap-label', id: TITLE_ID, text: t('player.blocked.button') }),
    );
    return {
      el: h(
        'section',
        { class: 'player-own__card', attrs: { 'aria-labelledby': TITLE_ID } },
        tap,
        text(t('player.blocked.hint'), 'player-own__text player-own__text--dim'),
        channelLine(slot?.channel ?? tunedChannel(ctx), slot?.airing.program),
      ),
      focus: tap,
      announce: t('player.blocked.button'),
    };
  }

  function errorView(): View {
    const slot = ctx.player.slot;
    const retry = button('btn btn--outline player-own__btn-light', 'refresh', t('common.retry'), () => {
      // The YouTube API never loaded (network, blocker): only a reload can bring the player back.
      if (!ctx.player.iframe && store.get().consented) location.reload();
      else {
        // Every video that could fill this slot failed on this device: forget those failures and try them again
        // (otherwise the engine would keep showing this screen until they expire).
        if (ctx.player.slot?.unplayable) ctx.failed.clear();
        ctx.player.refresh();
      }
    });
    const next = button('btn btn--primary', 'chevronRight', t('player.error.next'), () => ctx.zap(1));
    return {
      el: h(
        'div',
        { class: 'player-own__stack' },
        colorBars(),
        card(
          title(t('player.error.title')),
          text(t(slot ? 'player.error.noVideo' : 'player.error.noProgram')),
          channelLine(slot?.channel ?? tunedChannel(ctx)),
          h('div', { class: 'player-own__actions' }, retry, next),
        ),
      ),
      focus: next,
      announce: t('player.error.title'),
    };
  }

  function configErrorView(): View {
    const slot = ctx.player.slot;
    // Kids mode: no link out (GitHub, YouTube); the grown-up goes through the parental gate.
    const main = kids()
      ? adultButton()
      : externalLink(
          repoFileUrl(CONFIG.repoUrl, 'docs/SETUP.md'),
          [icon('info'), h('span', { text: t('player.config.docs') })],
          'btn btn--outline player-own__btn-light',
        );
    const watch =
      slot && !kids()
        ? externalLink(
            youtubeWatchUrl(slot.episode.id, slot.episode.live ? null : livePosition(slot, ctx.now())),
            [icon('external'), h('span', { text: t('player.watchYt') })],
            'btn btn--primary',
          )
        : null;
    return {
      el: card(
        h('span', { class: 'player-own__halo player-own__halo--warn' }, icon('alert')),
        title(t('player.config.title')),
        text(t('player.config.body')),
        h('div', { class: 'player-own__actions' }, main, watch),
      ),
      focus: main,
      announce: t('player.config.title'),
    };
  }

  function standbyView(): View {
    const slot = ctx.player.slot;
    return {
      el: card(
        h('span', { class: 'player-own__halo player-own__halo--soft' }, icon('tv')),
        title(t('player.standby.title'), 'player-own__title--sm'),
        text(t('player.standby.body')),
        channelLine(slot?.channel ?? tunedChannel(ctx), slot?.airing.program),
      ),
    };
  }

  function intermissionView(): View {
    const slot = ctx.player.slot;
    if (!slot) return loadingView();
    const next = upNext(slot, 'intermission');
    const count = h('p', { class: 'player-own__countdown' });
    const headline =
      next.episode && next.program === slot.airing.program ? next.episode.title : tx(next.program.title);
    const sub = next.episode && next.program !== slot.airing.program ? next.episode.title : '';
    return {
      el: card(
        eyebrow(`${t('player.break.eyebrow')} · ${t('common.next')}`),
        next.episode ? thumbnail(next.episode.id, 'player-own__thumb') : null,
        title(headline, 'player-own__title--sm'),
        sub ? text(sub, 'player-own__text player-own__text--dim') : null,
        next.episode ? attribution(next.program) : null,
        count,
      ),
      tick: (now) => setText(count, t('player.break.startsIn', countdown(next.at, now))),
      announce: `${t('player.break.eyebrow')}. ${t('common.next')}: ${headline}`,
    };
  }

  function build(kind: ScreenKind): View {
    switch (kind) {
      case 'consent':
        return consentView();
      case 'loading':
        return loadingView();
      case 'off':
        return offView();
      case 'hold':
        return holdView();
      case 'bedtime':
        return bedtimeView();
      case 'limit':
        return limitView();
      case 'blocked':
        return blockedView();
      case 'error':
        return errorView();
      case 'config-error':
        return configErrorView();
      case 'standby':
        return standbyView();
      case 'intermission':
        return intermissionView();
    }
  }

  // ------------------------------------------------------------------ rendering

  function keyFor(kind: ScreenKind): string {
    const s = store.get();
    const base = `${kind}|${getLang()}|${s.kids ? 1 : 0}`;
    switch (kind) {
      case 'consent':
      case 'limit':
        return base;
      case 'bedtime':
        return `${base}|${s.bedtime.wakeAt}`;
      case 'off':
        return `${base}|${ctx.player.offReason ?? ''}`;
      default:
        return `${base}|${s.channelId ?? ''}|${slotKey(ctx.player.slot)}`;
    }
  }

  /**
   * The focused button left with its screen: keep the focus in the player area (#screen, tabindex=-1, never in the
   * Tab order) instead of letting it fall to <body> (WCAG 2.4.3).
   */
  function keepFocusInPlayer(): void {
    const active = document.activeElement;
    if (active && active !== document.body && !host.contains(active) && active.isConnected) return;
    if (!screen.hasAttribute('tabindex')) screen.tabIndex = -1;
    screen.focus({ preventScroll: true });
  }

  function render(): void {
    const kind = screenFor(status.get(), status.hasPlayer(), ctx.player.offReason);
    const hadFocus = host.contains(document.activeElement);
    if (!kind) {
      if (currentKind) {
        host.hidden = true;
        host.replaceChildren();
        host.className = 'player-own';
        currentKind = null;
        currentKey = '';
        ticker = null;
        if (hadFocus) keepFocusInPlayer();
      }
      return;
    }
    const key = keyFor(kind);
    if (key === currentKey) return;

    const isNewKind = kind !== currentKind;
    const view = build(kind);
    currentKind = kind;
    currentKey = key;
    ticker = view.tick ?? null;
    host.className = `player-own player-own--${kind}`;
    host.replaceChildren(view.el);
    host.hidden = false;
    ticker?.(ctx.now());

    if (isNewKind && view.announce) deps.announce(view.announce);
    // Keep keyboard/remote users on the main action; never steal focus from elsewhere on the page.
    const idle = !document.activeElement || document.activeElement === document.body;
    if (view.focus && (hadFocus || (idle && document.documentElement.classList.contains('tv')))) {
      view.focus.focus({ preventScroll: true });
    } else if (hadFocus) {
      // e.g. "Ligar a TV" → the loading card, which has no button.
      keepFocusInPlayer();
    }
  }

  status.subscribe(render);
  ctx.bus.on('player:power', render);
  ctx.bus.on('slot:changed', render);
  store.select((s) => s.kids, render);
  store.select((s) => s.channelId, render);
  store.select((s) => s.bedtime.wakeAt, render);
  onLangChange(() => {
    currentKey = '';
    render();
  });
  render();

  return {
    render,
    tick(now) {
      ticker?.(now);
    },
  };
}
