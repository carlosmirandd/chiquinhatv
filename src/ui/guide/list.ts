/**
 * List view of the guide ("Agora"): one card per channel with what is on now — thumbnail, title, progress
 * and what comes next. Tapping the card tunes the channel. Each card can expand the full day list.
 * Used on phones (auto view under 720 px), in kids mode (bigger cards) and whenever the viewer picks "Lista".
 *
 * On other days the card shows the program at the same time of day, and tapping opens its details.
 */
import type { AppContext } from '../../app/context';
import { airingTimeline, airingsInRange, resolveSlot } from '../../core/schedule';
import { t } from '../../i18n';
import type { Airing, Channel, LiveSlot } from '../../types';
import { h, setAttr, setText } from '../dom';
import { icon } from '../icons';
import * as L from './labels';
import * as M from './model';
import { focusFid, keepFocus, revealOnPage, thumbImage } from './util';

export interface ListActions {
  tune(channelId: string): void;
  openDetail(channelId: string, at: number): void;
  toggleFavorite(channelId: string): void;
}

export interface ListInput {
  channels: Channel[];
  day: M.DayRange;
  today: M.DayRange;
  now: number;
  tunedId: string | null;
  favorites: ReadonlySet<string>;
  reminders: ReadonlySet<string>;
}

interface Card {
  channel: Channel;
  el: HTMLElement;
  /** Re-render the card at this instant (episode or program change). */
  boundary: number;
  airing: Airing | null;
  fill: HTMLElement | null;
  remaining: HTMLElement | null;
  episodeEnd: number;
}

export class ListView {
  readonly el: HTMLElement;
  private input: ListInput | null = null;
  private cards = new Map<string, Card>();
  /** Channels whose full day list is open (kept across re-renders). */
  private expanded = new Set<string>();
  /** Last focused control, to give the focus back after a sheet closes over a re-rendered list. */
  private lastFid: string | null = null;

  constructor(
    private readonly ctx: AppContext,
    private readonly actions: ListActions,
  ) {
    this.el = h('ul', { class: 'guide-list', attrs: { role: 'list' } });
    this.el.addEventListener('focusin', (e) => {
      const fid = (e.target as HTMLElement).dataset?.fid;
      if (fid) this.lastFid = fid;
    });
  }

  update(input: ListInput): void {
    this.input = { ...input };
    keepFocus(this.el, () => {
      this.cards.clear();
      this.el.replaceChildren(...input.channels.map((c) => this.card(c)));
    });
  }

  tick(now: number): void {
    const input = this.input;
    if (!input) return;
    input.now = now;
    for (const card of [...this.cards.values()]) {
      if (now >= card.boundary) {
        // The list survives the swap (the old card does not): the focused control's twin in the new card gets the focus.
        keepFocus(this.el, () => card.el.replaceWith(this.card(card.channel)));
        continue;
      }
      if (card.airing && card.fill) card.fill.style.setProperty('--progress', M.progressOf(card.airing, now).toFixed(4));
      if (card.remaining) setText(card.remaining, L.remainingText(card.episodeEnd, now));
    }
  }

  setTuned(channelId: string | null): void {
    if (this.input) this.input.tunedId = channelId;
    for (const card of this.cards.values()) card.el.classList.toggle('is-tuned', card.channel.id === channelId);
  }

  /** Scroll to a channel's card; optionally focus its main button. */
  focusChannel(channelId: string | null, focus: boolean): void {
    const card = (channelId ? this.cards.get(channelId) : undefined) ?? this.cards.values().next().value;
    if (!card) return;
    revealOnPage(card.el, true);
    if (focus) focusFid(card.el, `main:${card.channel.id}`);
  }

  restoreFocus(): void {
    if (this.lastFid) focusFid(this.el, this.lastFid);
  }

  // ------------------------------------------------------------------------------------------------ rendering

  private card(channel: Channel): HTMLElement {
    const input = this.input!;
    const programs = this.ctx.grade.programs();
    const name = L.channelName(channel);
    const fav = input.favorites.has(channel.id);
    const category = this.ctx.grade.category(channel.category);
    const isToday = input.day.offset === 0;
    const dayAirings = airingsInRange(channel, programs, input.day.start, input.day.end);

    const record: Card = { channel, el: null as unknown as HTMLElement, boundary: Infinity, airing: null, fill: null, remaining: null, episodeEnd: 0 };

    let featured: Airing | undefined;
    let slot: LiveSlot | null = null;
    if (isToday) {
      slot = resolveSlot(channel, programs, input.now, this.ctx.failed.asSet());
      featured = slot?.airing;
    } else {
      const sameTime = M.sameTimeOnDay(input.now, M.toWindow(input.today), M.toWindow(input.day));
      featured = M.airingNear(dayAirings, sameTime);
    }

    const head = h(
      'div',
      { class: 'guide-card__head' },
      h('span', { class: 'guide-card__dot', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'guide-card__num', text: String(channel.number) }),
      h('h3', { class: 'guide-card__name', text: name }),
      h('span', { class: 'badge badge--mint guide-card__tuned', text: t('guide.tuned') }),
      h(
        'button',
        {
          class: ['icon-btn', 'guide-card__fav', fav && 'is-on'],
          type: 'button',
          attrs: { 'aria-pressed': String(fav), 'aria-label': t('guide.favToggle', name) },
          dataset: { fid: `fav:${channel.id}` },
          on: { click: () => this.actions.toggleFavorite(channel.id) },
        },
        icon(fav ? 'starFilled' : 'star'),
      ),
      featured
        ? h(
            'button',
            {
              class: 'icon-btn guide-card__info',
              type: 'button',
              attrs: { 'aria-label': `${t('guide.list.details')}: ${L.programTitle(featured)}` },
              dataset: { fid: `info:${channel.id}` },
              on: { click: () => this.actions.openDetail(channel.id, featured.start) },
            },
            icon('info'),
          )
        : null,
    );

    let body: HTMLElement;
    let credit: HTMLElement | null = null;
    if (isToday && slot) {
      body = this.liveBody(channel, slot, record);
      credit = this.credit(slot);
    } else if (!isToday && featured) {
      body = this.laterBody(channel, featured, dayAirings);
    } else {
      body = h('p', { class: 'guide-card__empty muted', text: t('guide.list.nothing') });
    }

    const expanded = this.expanded.has(channel.id);
    const listId = `guide-day-${channel.id.replace(/[^\w-]/g, '')}`;
    const dayList = h('ol', { class: 'guide-card__day', id: listId, hidden: !expanded });
    if (expanded) this.fillDay(dayList, channel, dayAirings);
    const toggle = h(
      'button',
      {
        class: 'guide-card__toggle',
        type: 'button',
        attrs: { 'aria-expanded': String(expanded), 'aria-controls': listId },
        dataset: { fid: `day:${channel.id}` },
      },
      h('span', { text: expanded ? t('guide.list.hideDay') : t('guide.list.showDay') }),
      icon('chevronDown'),
    );
    toggle.addEventListener('click', () => {
      const open = !this.expanded.has(channel.id);
      if (open) this.expanded.add(channel.id);
      else this.expanded.delete(channel.id);
      setAttr(toggle, 'aria-expanded', String(open));
      setText(toggle.firstElementChild!, open ? t('guide.list.hideDay') : t('guide.list.showDay'));
      dayList.hidden = !open;
      if (open) this.fillDay(dayList, channel, dayAirings);
      else dayList.replaceChildren();
    });

    const el = h(
      'li',
      {
        class: ['guide-card', 'card', channel.id === input.tunedId && 'is-tuned', isToday && 'is-today'],
        dataset: { channel: channel.id },
        style: { '--cat-color': M.safeColor(category?.color) ?? undefined },
      },
      head,
      body,
      credit,
      toggle,
      dayList,
    );
    record.el = el;
    this.cards.set(channel.id, record);
    return el;
  }

  /** Today: what is on now. The whole block is one big "tune" button. */
  private liveBody(channel: Channel, slot: LiveSlot, record: Card): HTMLElement {
    const input = this.input!;
    const airing = slot.airing;
    const title = L.programTitle(airing);
    const showEpisode = slot.episode.title && slot.episode.title !== title;
    const fill = h('span', { class: 'guide-card__fill', style: { '--progress': M.progressOf(airing, input.now).toFixed(4) } });
    const remaining = h('span', { class: 'guide-card__left', text: L.remainingText(slot.episodeEnd, input.now) });
    const next = slot.nextAiring;

    record.airing = airing;
    record.fill = fill;
    record.remaining = remaining;
    record.episodeEnd = slot.episodeEnd;
    record.boundary = Math.min(slot.episodeEnd, airing.end);

    return h(
      'button',
      {
        class: 'guide-card__main',
        type: 'button',
        attrs: { 'aria-label': t('guide.list.watch', channel.number, L.channelName(channel), title) },
        dataset: { fid: `main:${channel.id}` },
        on: { click: () => this.actions.tune(channel.id) },
      },
      h(
        'span',
        { class: 'guide-card__media' },
        thumbImage(slot.episode, 'guide-card__thumb'),
        h('span', { class: 'badge badge--live guide-card__live', text: t('common.live') }),
        h('span', { class: 'guide-card__play', attrs: { 'aria-hidden': 'true' } }, icon('play')),
      ),
      h(
        'span',
        { class: 'guide-card__info' },
        h('span', { class: 'guide-card__title', text: title }),
        showEpisode ? h('span', { class: 'guide-card__episode', text: slot.episode.title }) : null,
        h('span', { class: 'guide-card__bar', attrs: { 'aria-hidden': 'true' } }, fill),
        h(
          'span',
          { class: 'guide-card__times' },
          h('span', { text: L.timeRange(airing.start, airing.end) }),
          slot.episode.live ? null : remaining,
        ),
        next ? h('span', { class: 'guide-card__next', text: t('guide.list.next', L.programTitle(next), L.clock(next.start)) }) : null,
      ),
    );
  }

  /** Another day: the program at the same time of day; tapping opens its details. */
  private laterBody(channel: Channel, airing: Airing, dayAirings: Airing[]): HTMLElement {
    const input = this.input!;
    const programs = this.ctx.grade.programs();
    const title = L.programTitle(airing);
    const first = airingTimeline(channel, programs, airing, 1)[0];
    const after = M.neighbourAiring(dayAirings, airing.start, 1);
    return h(
      'button',
      {
        class: 'guide-card__main',
        type: 'button',
        attrs: {
          'aria-label': t('guide.list.open', channel.number, L.channelName(channel), title, L.whenRange(airing, input.now)),
        },
        dataset: { fid: `main:${channel.id}` },
        on: { click: () => this.actions.openDetail(channel.id, airing.start) },
      },
      h('span', { class: 'guide-card__media' }, first ? thumbImage(first.episode, 'guide-card__thumb') : null),
      h(
        'span',
        { class: 'guide-card__info' },
        h('span', { class: 'guide-card__eyebrow', text: t('guide.list.atThisTime') }),
        h('span', { class: 'guide-card__title', text: title }),
        h('span', { class: 'guide-card__times' }, h('span', { text: L.timeRange(airing.start, airing.end) })),
        after ? h('span', { class: 'guide-card__next', text: t('guide.list.then', L.programTitle(after), L.clock(after.start)) }) : null,
      ),
    );
  }

  /**
   * Attribution: the video comes from YouTube (title + creator, with a link at the current second). Kids mode: text
   * only, no outbound link (the video's title is on the card already).
   */
  private credit(slot: LiveSlot): HTMLElement | null {
    const creator = slot.airing.program.creator?.trim();
    const by = h('span', { class: 'guide-card__by', text: creator ? t('guide.yt.videoBy', creator) : t('guide.yt.video') });
    if (!M.guideOffers(this.ctx.store.get().kids).youtubeLinks) return h('p', { class: 'guide-card__credit' }, by);
    const link = h('a', {
      class: 'guide-card__yt',
      href: M.watchUrl(slot.episode.id) ?? 'https://www.youtube.com/',
      target: '_blank',
      rel: 'noopener noreferrer',
      dataset: { fid: `yt:${slot.channel.id}` },
      attrs: { 'aria-label': `${t('guide.yt.watch')}: ${slot.episode.title || L.programTitle(slot.airing)}` },
      text: t('guide.yt.watch'),
    });
    // Open at the live second (computed on click, so it is always current).
    link.addEventListener('click', () => {
      const seconds = slot.episode.live ? undefined : (this.ctx.now() - slot.episodeStart) / 1000 + (slot.playFrom - slot.offset);
      const url = M.watchUrl(slot.episode.id, seconds);
      if (url) link.href = url;
    });
    link.append(icon('external'));
    return h('p', { class: 'guide-card__credit' }, by, link);
  }

  private fillDay(list: HTMLElement, channel: Channel, airings: Airing[]): void {
    const input = this.input!;
    list.replaceChildren(
      ...airings.map((a) => {
        const phase = M.phaseOf(a, input.now);
        const title = L.programTitle(a);
        const reminder = input.reminders.has(M.airingKey(channel.id, a.start));
        return h(
          'li',
          null,
          h(
            'button',
            {
              class: ['guide-card__item', `is-${phase}`],
              type: 'button',
              attrs: {
                'aria-current': phase === 'live' ? 'time' : null,
                'aria-label': L.cellLabel(channel, a, input.now, { reminder }),
              },
              dataset: { fid: `item:${channel.id}:${a.start}` },
              on: { click: () => this.actions.openDetail(channel.id, a.start) },
            },
            h('span', { class: 'guide-card__item-time', text: L.clock(Math.max(a.start, input.day.start)) }),
            h('span', { class: 'guide-card__item-title', text: title }),
            phase === 'live' ? h('span', { class: 'badge badge--live', text: t('guide.detail.onAir') }) : null,
            reminder ? h('span', { class: 'guide-card__item-bell' }, icon('bellFilled')) : null,
          ),
        );
      }),
    );
  }
}
