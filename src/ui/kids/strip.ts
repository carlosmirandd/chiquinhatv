/**
 * "Agora → Depois" strip: a visual schedule for predictability (a common support for autistic children), shown
 * below the stage in kids mode only — never over the player.
 *
 *   [ Agora: thumbnail · program · calm ring timer ]  →  [ Depois: thumbnail · next program · start time ]
 *   gentle cue line ("Daqui a pouco vem …")                                         [🔒 Para adultos]
 *
 * When the TV sleeps for bedtime or the daily limit, the same two cards tell the routine instead
 * ("Hora de dormir → A TV volta às 07:00"). No sounds, no blinking; motion follows prefers-reduced-motion.
 * Updates per tick touch only text/attributes that changed.
 */
import type { AppContext } from '../../app/context';
import { airingTimeline } from '../../core/schedule';
import { formatClock } from '../../core/time';
import { locale, t, tx } from '../../i18n';
import type { Airing, LiveSlot } from '../../types';
import { h, setAttr, setText } from '../dom';
import { icon, type IconName } from '../icons';
import type { BedtimeController } from './bedtime';
import { minutesLeft, pickCue, ringFraction, timerText, type CueKind } from './stripLogic';

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_R = 20;
const RING_C = 2 * Math.PI * RING_R;
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;

const thumbUrl = (videoId: string) => `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;

interface CardRefs {
  el: HTMLElement;
  img: HTMLImageElement;
  art: HTMLElement;
  label: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
}

type Art = 'tv' | 'night' | 'sun' | 'play';

/** What the two cards show (computed on events; the timer and cue are updated per tick). */
type View =
  | { mode: 'loading' }
  | { mode: 'empty'; noChannels: boolean }
  | { mode: 'rest'; reason: 'bedtime' | 'limit' }
  | { mode: 'live'; slot: LiveSlot; next: { airing: Airing; title: string; thumb: string | null } | null };

function buildCard(kind: 'now' | 'next'): CardRefs {
  const img = h('img', { class: 'kids-strip__thumb', alt: '', decoding: 'async', width: 320, height: 180, hidden: true });
  const art = h('div', { class: 'kids-strip__art', attrs: { 'aria-hidden': 'true' } });
  const label = h('p', { class: 'kids-strip__label' });
  const title = h('h3', { class: 'kids-strip__title' });
  const meta = h('p', { class: 'kids-strip__meta' });
  const el = h(
    'article',
    { class: ['kids-strip__card', `kids-strip__card--${kind}`] },
    h('div', { class: 'kids-strip__media' }, img, art),
    h('div', { class: 'kids-strip__body' }, label, title, meta),
  );
  // A missing thumbnail falls back to the friendly placeholder art.
  img.addEventListener('error', () => {
    img.hidden = true;
    art.hidden = false;
  });
  return { el, img, art, label, title, meta };
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export class KidsStrip {
  readonly el: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly now: CardRefs;
  private readonly next: CardRefs;
  private readonly arrow: HTMLElement;
  private readonly timer: HTMLElement;
  private readonly ringFill: SVGCircleElement;
  private readonly timerValue: HTMLElement;
  private readonly timerUnit: HTMLElement;
  private readonly cue: HTMLElement;
  private readonly cueIcon: HTMLElement;
  private readonly cueText: HTMLElement;
  private readonly lock: HTMLButtonElement;
  private readonly lockText: HTMLElement;

  private view: View = { mode: 'loading' };
  private viewKey = '';
  private lastMinutes = -1;
  private lastDash = '';
  private lastCue = '';

  constructor(
    private readonly ctx: AppContext,
    private readonly bedtime: BedtimeController,
  ) {
    this.now = buildCard('now');
    this.next = buildCard('next');
    this.arrow = h('div', { class: 'kids-strip__arrow', attrs: { 'aria-hidden': 'true' } }, icon('chevronRight'));

    // Calm ring timer (like a visual timer disc): one full ring = 60 minutes.
    const ring = svg('svg', { viewBox: '0 0 48 48', class: 'kids-strip__ring', 'aria-hidden': 'true', focusable: 'false' });
    ring.append(
      svg('circle', { cx: 24, cy: 24, r: RING_R, class: 'kids-strip__ring-track' }),
      (this.ringFill = svg('circle', {
        cx: 24,
        cy: 24,
        r: RING_R,
        class: 'kids-strip__ring-fill',
        'stroke-dasharray': RING_C.toFixed(2),
        'stroke-dashoffset': '0',
        transform: 'rotate(-90 24 24)',
      })),
    );
    this.timerValue = h('span', { class: 'kids-strip__timer-value' });
    this.timerUnit = h('span', { class: 'kids-strip__timer-unit' });
    this.timer = h(
      'div',
      { class: 'kids-strip__timer', attrs: { role: 'img' } },
      ring,
      h('span', { class: 'kids-strip__timer-text', attrs: { 'aria-hidden': 'true' } }, this.timerValue, this.timerUnit),
    );
    this.now.el.append(this.timer);

    this.cueIcon = h('span', { class: 'kids-strip__cue-icon', attrs: { 'aria-hidden': 'true' } });
    this.cueText = h('span', { class: 'kids-strip__cue-text' });
    this.cue = h('p', { class: 'kids-strip__cue', attrs: { 'aria-live': 'polite' } }, this.cueIcon, this.cueText);

    this.lockText = h('span');
    this.lock = h(
      'button',
      {
        class: 'kids-strip__lock',
        type: 'button',
        on: { click: () => ctx.bus.emit('ui:open', { sheet: 'parental' }) },
      },
      icon('lock'),
      this.lockText,
    );

    const headingId = 'kids-strip-title';
    this.heading = h('h2', { class: 'visually-hidden', id: headingId });
    this.el = h(
      'section',
      { class: 'kids-strip', attrs: { 'aria-labelledby': headingId }, hidden: true },
      this.heading,
      h('div', { class: 'kids-strip__row' }, this.now.el, this.arrow, this.next.el),
      h('div', { class: 'kids-strip__footer' }, this.cue, this.lock),
    );
    this.renderStatic();
  }

  /** Language changed: redo every text. */
  relabel(): void {
    this.renderStatic();
    this.viewKey = '';
    this.lastMinutes = -1;
    this.lastCue = '';
    this.update();
  }

  /** Called on every tick and on relevant events. Cheap when nothing changed. */
  update(now: number = this.ctx.now()): void {
    const kids = this.ctx.store.get().kids;
    if (this.el.hidden === kids) this.el.hidden = !kids;
    if (!kids) return;
    this.view = this.computeView();
    const key = this.keyOf(this.view);
    if (key !== this.viewKey) {
      this.viewKey = key;
      this.render(this.view);
      this.lastMinutes = -1;
      this.lastDash = '';
    }
    this.updateTimer(now);
    this.updateCue(now);
  }

  // ---------------------------------------------------------------------------

  private renderStatic(): void {
    setText(this.heading, t('kids.strip.label'));
    setText(this.lockText, t('kids.strip.adults'));
    setAttr(this.lock, 'aria-label', t('kids.strip.adultsAria'));
  }

  private computeView(): View {
    const { player, grade } = this.ctx;
    if (!player.isPoweredOn && (player.offReason === 'bedtime' || player.offReason === 'limit')) {
      return { mode: 'rest', reason: player.offReason };
    }
    if (!grade.loaded) return { mode: 'loading' };
    const slot = player.slot;
    if (!slot) return { mode: 'empty', noChannels: !grade.channels().some((c) => this.ctx.canTune(c)) };
    const nextAiring = slot.nextAiring;
    let next: Extract<View, { mode: 'live' }>['next'] = null;
    if (nextAiring) {
      const first = airingTimeline(slot.channel, grade.programs(), nextAiring, 1)[0];
      next = { airing: nextAiring, title: tx(nextAiring.program.title), thumb: first ? first.episode.id : null };
    }
    return { mode: 'live', slot, next };
  }

  private keyOf(v: View): string {
    switch (v.mode) {
      case 'loading':
        return 'loading';
      case 'empty':
        return `empty|${v.noChannels}`;
      case 'rest':
        return `rest|${v.reason}|${this.ctx.store.get().bedtime.wakeAt}`;
      case 'live':
        return [
          'live',
          v.slot.channel.id,
          v.slot.airing.start,
          v.slot.airing.programId,
          v.slot.episode.id,
          v.next?.airing.start ?? '',
          v.next?.airing.programId ?? '',
          v.next?.thumb ?? '',
        ].join('|');
    }
  }

  private setArt(card: CardRefs, art: Art | null, thumb: string | null, color?: string): void {
    if (thumb) {
      const src = thumbUrl(thumb);
      if (card.img.getAttribute('src') !== src) card.img.src = src;
      card.img.hidden = false;
      card.art.hidden = true;
    } else {
      card.img.hidden = true;
      card.img.removeAttribute('src');
      card.art.hidden = false;
    }
    const kind = art ?? 'tv';
    if (card.art.dataset.art !== kind) {
      card.art.dataset.art = kind;
      const icons: Record<Art, IconName> = { tv: 'tv', night: 'moonStars', sun: 'sun', play: 'heart' };
      card.art.replaceChildren(icon(icons[kind]));
    }
    // Program pastel (validated: grade data is untrusted) tints the placeholder.
    if (color && HEX_COLOR.test(color)) card.el.style.setProperty('--kids-program', color);
    else card.el.style.removeProperty('--kids-program');
  }

  private fill(card: CardRefs, label: string, title: string, meta: string): void {
    setText(card.label, label);
    setText(card.title, title);
    setText(card.meta, meta);
    card.meta.hidden = !meta;
  }

  private render(v: View): void {
    const now = this.now;
    const next = this.next;
    this.el.dataset.mode = v.mode;
    now.el.classList.toggle('is-loading', v.mode === 'loading');
    next.el.classList.toggle('is-loading', v.mode === 'loading');

    switch (v.mode) {
      case 'loading':
        this.fill(now, t('kids.strip.now'), '', '');
        this.fill(next, t('kids.strip.next'), '', '');
        this.setArt(now, 'tv', null);
        this.setArt(next, 'tv', null);
        this.showNext(true);
        this.timer.hidden = true;
        break;
      case 'empty':
        this.fill(now, t('kids.strip.now'), t('kids.strip.nothing'), v.noChannels ? t('kids.strip.noChannels') : t('kids.strip.nothingText'));
        this.setArt(now, 'tv', null);
        this.showNext(false);
        this.timer.hidden = true;
        break;
      case 'rest': {
        const bedtime = v.reason === 'bedtime';
        const wakeAt = this.ctx.store.get().bedtime.wakeAt;
        this.fill(
          now,
          t('kids.strip.now'),
          bedtime ? t('kids.rest.bedtimeTitle') : t('kids.rest.limitTitle'),
          bedtime ? t('kids.rest.bedtimeText') : t('kids.rest.limitText'),
        );
        this.fill(
          next,
          t('kids.strip.next'),
          bedtime ? t('kids.rest.wake', wakeAt) : t('kids.rest.tomorrow'),
          bedtime ? t('kids.rest.wakeText') : t('kids.rest.tomorrowText'),
        );
        this.setArt(now, bedtime ? 'night' : 'play', null);
        this.setArt(next, 'sun', null);
        this.showNext(true);
        this.timer.hidden = true;
        break;
      }
      case 'live': {
        const program = v.slot.airing.program;
        this.fill(now, t('kids.strip.now'), tx(program.title), t('kids.strip.credit', program.creator ?? ''));
        this.setArt(now, 'tv', v.slot.episode.id, program.color);
        this.timer.hidden = false;
        if (v.next) {
          this.fill(next, t('kids.strip.next'), v.next.title, t('kids.strip.at', formatClock(v.next.airing.start, locale())));
          this.setArt(next, 'tv', v.next.thumb, v.next.airing.program.color);
          this.showNext(true);
        } else {
          this.showNext(false);
        }
        break;
      }
    }
  }

  private showNext(show: boolean): void {
    this.next.el.hidden = !show;
    this.arrow.hidden = !show;
    this.el.classList.toggle('kids-strip--single', !show);
  }

  private updateTimer(now: number): void {
    const v = this.view;
    if (v.mode !== 'live') return;
    const left = Math.max(0, v.slot.airing.end - now);
    const minutes = minutesLeft(left);
    if (minutes !== this.lastMinutes) {
      this.lastMinutes = minutes;
      const text = timerText(minutes);
      setText(this.timerValue, text.value);
      setText(this.timerUnit, text.unit ? t(`kids.strip.unit.${text.unit}`) : '');
      setAttr(this.timer, 'aria-label', t('kids.strip.left', minutes));
    }
    // Quantized so the attribute changes a few hundred times per hour at most.
    const dash = (RING_C * (1 - Math.round(ringFraction(left) * 480) / 480)).toFixed(2);
    if (dash !== this.lastDash) {
      this.lastDash = dash;
      this.ringFill.setAttribute('stroke-dashoffset', dash);
    }
  }

  private updateCue(now: number): void {
    const v = this.view;
    const s = this.ctx.store.get();
    // Bedtime on its own (kids) clock; `now` is the schedule's, for the program timer.
    const status = this.bedtime.status();
    const msToOff = this.bedtime.msToOff();
    const phase = status.active ? status.effective : null;
    let kind: CueKind | null = null;
    let nextTitle = '';
    if (v.mode === 'live') {
      const next = v.next;
      nextTitle = next?.title || t('kids.cue.genericProgram');
      kind = pickCue({
        cues: s.kidsSettings.transitionCues,
        programLeftMs: v.slot.airing.end - now,
        hasNext: !!next && next.airing.programId !== v.slot.airing.programId,
        phase,
        msToOff,
      });
    } else if (v.mode === 'empty') {
      kind = pickCue({ cues: s.kidsSettings.transitionCues, programLeftMs: null, hasNext: false, phase, msToOff });
    }
    const winddown = phase === 'winddown';
    if (this.el.classList.contains('kids-strip--winddown') !== winddown) this.el.classList.toggle('kids-strip--winddown', winddown);
    const key = kind ? `${kind}|${nextTitle}` : '';
    if (key === this.lastCue) return;
    this.lastCue = key;
    this.cue.dataset.kind = kind ?? '';
    if (!kind) {
      this.cue.classList.remove('is-visible');
      setText(this.cueText, '');
      this.cueIcon.replaceChildren();
      return;
    }
    const text: Record<CueKind, string> = {
      'next-soon': t('kids.cue.nextSoon', nextTitle),
      'next-now': t('kids.cue.nextNow', nextTitle),
      winddown: t('kids.cue.winddown'),
      'bedtime-soon': t('kids.cue.bedtimeSoon'),
      'bedtime-now': t('kids.cue.bedtimeNow'),
    };
    const iconName: IconName = kind.startsWith('next') ? 'sparkles' : 'moonStars';
    this.cueIcon.replaceChildren(icon(iconName));
    setText(this.cueText, text[kind]);
    this.cue.classList.add('is-visible');
  }
}
