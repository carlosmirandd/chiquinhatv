/**
 * The OSD slot: the channel header at the top of the now panel (under the player on phones, beside it on
 * desktop, in the bar below the video in fullscreen) — never over the player.
 *
 * It has three modes sharing one fixed-height box, so switching never shifts the layout:
 * - normal: number tile, channel name, status pill + category (or the program, in the compact strip);
 * - banner: shown on channel change and on `osd:info` for 4 s — number, name and "now → next";
 * - digits: the big number typed with the remote (`remote:digits`), with the matching channel as preview.
 * Changes are spoken through a polite live region (the visual box itself is aria-hidden in the OSD modes).
 */
import type { AppContext } from '../../app/context';
import { locale, t, tx } from '../../i18n';
import { formatClock } from '../../core/time';
import type { Channel, LiveSlot } from '../../types';
import { h, setAttr, setText } from '../dom';
import { badgeFor, padDigits, type BadgeKind } from './state';
import type { PlayerStatus } from '../../state/events';
import './strings';

const BANNER_MS = 4000;
/** Safety net if the remote module never sends the closing `digits: ''`. */
const DIGITS_MS = 6000;

type Mode = 'normal' | 'banner' | 'digits';

export interface OsdHead {
  el: HTMLElement;
  /** Channel identity + program for the normal mode. */
  setChannel(channel: Channel | undefined, slot: LiveSlot | null): void;
  setStatus(status: PlayerStatus): void;
  /** Channel banner (number, name, now → next) for 4 s. */
  banner(slot: LiveSlot | null): void;
  /** Typed number preview; '' ends the preview. */
  digits(value: string): void;
}

const BADGE_KEYS: Record<BadgeKind, string> = {
  live: 'player.badge.live',
  tuning: 'player.badge.tuning',
  paused: 'player.badge.paused',
  break: 'player.badge.break',
  off: 'player.badge.off',
  standby: 'player.badge.standby',
  nosignal: 'player.badge.nosignal',
};

export function createOsdHead(ctx: AppContext, announce: (text: string) => void): OsdHead {
  const tileNum = h('span', { class: 'now-panel__tile-num' });
  const tileDigits = h('span', { class: 'now-panel__tile-digits' });
  const tile = h('span', { class: 'now-panel__tile', attrs: { 'aria-hidden': 'true' } }, tileNum, tileDigits);

  const srNumber = h('span', { class: 'visually-hidden' });
  const name = h('span', { class: 'now-panel__chan-name-text' });
  const badge = h('span', { class: 'badge now-panel__badge', hidden: true });
  const category = h('span', { class: 'now-panel__chan-cat' });
  const program = h('span', { class: 'now-panel__chan-prog' });
  const normal = h(
    'div',
    { class: 'now-panel__chan-normal' },
    h('p', { class: 'now-panel__chan-name' }, srNumber, name),
    h('p', { class: 'now-panel__chan-sub' }, badge, category, program),
  );

  const osdName = h('p', { class: 'now-panel__osd-name' });
  const osdLine = h('p', { class: 'now-panel__osd-line' });
  const osd = h('div', { class: 'now-panel__chan-osd', attrs: { 'aria-hidden': 'true' } }, osdName, osdLine);

  const el = h(
    'div',
    { class: 'now-panel__chan', dataset: { mode: 'normal' } },
    tile,
    h('div', { class: 'now-panel__chan-text' }, normal, osd),
  );

  let mode: Mode = 'normal';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let channel: Channel | undefined;
  let status: PlayerStatus = 'idle';

  function setMode(next: Mode, ms?: number): void {
    clearTimeout(timer);
    mode = next;
    el.dataset.mode = next;
    // Restart the entrance animation on every banner/digit update.
    el.classList.remove('is-pop');
    if (next !== 'normal') {
      void el.offsetWidth;
      el.classList.add('is-pop');
    }
    if (ms) timer = setTimeout(() => setMode('normal'), ms);
  }

  /** Channel name; without a channel, "tuning in" while starting and "no channel" once the TV gave up. */
  function renderName(): void {
    const starting = status === 'idle' || status === 'tuning' || status === 'consent';
    setText(name, channel ? tx(channel.name) : t(starting ? 'player.loading' : 'player.osd.noChannel'));
  }

  function renderBadge(): void {
    const kind = badgeFor(status);
    badge.hidden = !kind;
    if (!kind) return;
    badge.className = `badge now-panel__badge now-panel__badge--${kind}${kind === 'live' ? ' badge--live' : ''}`;
    setText(badge, t(BADGE_KEYS[kind]));
  }

  return {
    el,

    setChannel(next, slot) {
      channel = next;
      setText(tileNum, next ? String(next.number) : '–––');
      setText(srNumber, next ? `${t('player.osd.channel', String(next.number))}, ` : '');
      renderName();
      const cat = next ? ctx.grade.category(next.category) : undefined;
      setText(category, cat ? `${cat.emoji} ${tx(cat.label)}` : '');
      setText(program, slot ? tx(slot.airing.program.title) : '');
      el.classList.toggle('now-panel__chan--empty', !next);
      renderBadge();
    },

    setStatus(next) {
      status = next;
      renderBadge();
      if (!channel) renderName();
    },

    banner(slot) {
      const ch = slot?.channel ?? channel;
      if (!ch) return;
      setText(tileNum, String(ch.number));
      setText(osdName, tx(ch.name));
      const parts: (Node | string)[] = [];
      let spoken = t(
        'player.announce.banner',
        ch.number,
        tx(ch.name),
        slot ? tx(slot.airing.program.title) : '…',
      );
      if (slot) {
        parts.push(
          h('span', { class: 'now-panel__osd-label', text: t('player.osd.now') }),
          h('span', { class: 'now-panel__osd-now', text: tx(slot.airing.program.title) }),
        );
        const next = slot.nextAiring;
        if (next) {
          const time = formatClock(next.start, locale());
          parts.push(
            h('span', { class: 'now-panel__osd-arrow', text: '→' }),
            h('span', { class: 'now-panel__osd-time', text: time }),
            h('span', { class: 'now-panel__osd-next', text: tx(next.program.title) }),
          );
          spoken += ` ${t('player.announce.next', time, tx(next.program.title))}`;
        }
      }
      osdLine.replaceChildren(...parts);
      setMode('banner', BANNER_MS);
      announce(spoken);
    },

    digits(value) {
      const clean = value.replace(/\D/g, '');
      if (!clean) {
        // Typing ended. If the channel changed, its banner is already showing: keep it.
        if (mode === 'digits') setMode('normal');
        return;
      }
      const padded = padDigits(clean);
      setText(tileDigits, padded);
      setText(osdName, t('player.osd.channel', padded));
      const match = ctx.grade.channelByNumber(Number(clean));
      const allowed = match && ctx.canTune(match);
      setText(
        osdLine,
        allowed ? tx(match.name) : clean.length >= 3 ? t('player.osd.notFound') : t('player.osd.typing'),
      );
      setAttr(el, 'data-match', allowed ? 'yes' : clean.length >= 3 ? 'no' : null);
      setMode('digits', DIGITS_MS);
      announce(t('player.announce.digits', clean));
    },
  };
}
