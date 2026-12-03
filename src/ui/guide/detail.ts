/**
 * Program detail sheet: what, where and when; the episode line-up of that airing (each with "Ver no
 * YouTube"), the next airings of the same program, and the actions — watch now, remind me, add to calendar,
 * print the day's schedule, share, favorite, and "Editar canal" on the viewer's own channels (opens the builder).
 *
 * Kids mode (M.guideOffers): no outbound links and no sharing. The attribution stays as text ("Vídeos do YouTube ·
 * creator", the episode titles); no "Ver no YouTube", creator link, calendar, share, reminders, notification prompt,
 * print or builder. Watching (tunes a kids channel) and favorites stay.
 *
 * Opened by the guide (click/Enter on a cell, list items), by the bus (`guide:open`) and by deep links
 * (`?canal=<n>&em=<start>`). Navigating to another airing re-renders the same sheet in place (no
 * close/open churn of the player standby).
 */
import type { AppContext } from '../../app/context';
import { airingTimeline, resolveSlot, type TimelineEntry } from '../../core/schedule';
import { formatDuration } from '../../core/time';
import { t, tx } from '../../i18n';
import type { Airing, Channel, Episode, LiveSlot } from '../../types';
import { h, setText } from '../dom';
import { icon } from '../icons';
import { openSheet, toast, type SheetHandle } from '../overlay';
import { printAgenda } from '../print/agenda';
import { dayOffsetOfKey } from '../print/agendaLogic';
import { buildIcs, googleCalendarUrl, icsFileName, icsUid, type CalendarEvent } from './ics';
import * as L from './labels';
import * as M from './model';
import { disableSystemNotifications, enableSystemNotifications, systemNotificationPermission, systemNotificationsOn } from './reminderEngine';
import { canRemind, hasReminder } from './reminders';
import { focusFid, keepFocus, thumbImage } from './util';

/** Episodes listed for one airing ("first ~12 entries"). */
const LINEUP_MAX = 12;
/** Upper bound when counting the rest of the line-up. */
const LINEUP_COUNT_LIMIT = 400;
/** Alarm of the .ics event. */
const ICS_ALARM_MIN = 5;

export interface DetailActions {
  tune(channelId: string): void;
  toggleFavorite(channelId: string): void;
  toggleReminder(channelId: string, start: number): void;
  /** The sheet closed (the guide gives the focus back to its view if needed). */
  closed(): void;
}

export class DetailSheet {
  private handle: SheetHandle | null = null;
  private channel: Channel | null = null;
  private airing: Airing | null = null;
  private phase: M.Phase | null = null;
  /** Next instant at which the sheet content changes (airing starts/ends, next episode on air). */
  private boundary = Infinity;
  private stateEl: HTMLElement | null = null;
  /** URL shown in a text field when neither Web Share nor the clipboard are available. */
  private shareFallback: string | null = null;
  private readonly content = h('div', { class: 'guide-detail' });
  private readonly footer = h('div', { class: 'guide-detail__actions' });

  constructor(
    private readonly ctx: AppContext,
    private readonly actions: DetailActions,
  ) {}

  get isOpen(): boolean {
    return !!this.handle;
  }

  /** Opens the airing of `channelId` that contains instant `at`. Returns false (with a toast) if impossible. */
  open(channelId: string, at: number): boolean {
    const { ctx } = this;
    if (!ctx.grade.loaded) return false;
    const channel = ctx.grade.channel(channelId);
    const airing = channel ? M.airingAtTime(channel, ctx.grade.programs(), at) : undefined;
    if (!channel || !airing) {
      toast(t('guide.detail.notFound'), { icon: 'info' });
      return false;
    }
    if (!ctx.canTune(channel)) {
      toast(t('guide.kidsBlocked'), { icon: 'lock' });
      return false;
    }
    this.channel = channel;
    this.airing = airing;
    this.shareFallback = null;
    if (this.handle) {
      this.render();
      this.handle.root.scrollTo({ top: 0 });
      this.focusFirst();
      return true;
    }
    this.render();
    this.handle = openSheet({
      title: L.programTitle(airing),
      body: this.content,
      footer: this.footer,
      wide: true,
      className: 'guide-sheet',
      initialFocus: this.footer.querySelector<HTMLElement>('.btn--primary') ?? undefined,
      onClose: () => {
        this.handle = null;
        this.channel = null;
        this.airing = null;
        this.stateEl = null;
        this.actions.closed();
      },
    });
    return true;
  }

  close(): void {
    this.handle?.close();
  }

  /** Re-render after a state change (language, reminders, favorites, kids mode, grade). */
  refresh(): void {
    if (!this.handle || !this.channel || !this.airing) return;
    const channel = this.ctx.grade.channel(this.channel.id);
    const airing = channel ? M.airingAtTime(channel, this.ctx.grade.programs(), this.airing.start) : undefined;
    if (!channel || !airing || !this.ctx.canTune(channel)) {
      this.close();
      return;
    }
    this.channel = channel;
    this.airing = airing;
    this.rerender();
  }

  tick(now: number): void {
    if (!this.handle || !this.airing) return;
    if (now >= this.boundary || M.phaseOf(this.airing, now) !== this.phase) this.rerender();
    else if (this.stateEl) setText(this.stateEl, L.phaseText(this.airing, now));
  }

  // ------------------------------------------------------------------------------------------------ rendering

  private rerender(): void {
    const root = this.handle?.root;
    if (!root) return;
    keepFocus(root, () => this.render());
    if (!root.contains(document.activeElement)) this.focusFirst();
  }

  private focusFirst(): void {
    const root = this.handle?.root;
    const el =
      root?.querySelector<HTMLElement>('.sheet__footer .btn--primary') ??
      root?.querySelector<HTMLElement>('.sheet__body a[href], .sheet__body button, .sheet__footer button');
    el?.focus({ preventScroll: true });
  }

  private render(): void {
    const channel = this.channel;
    const airing = this.airing;
    if (!channel || !airing) return;
    const { ctx } = this;
    const now = ctx.now();
    const programs = ctx.grade.programs();
    const s = ctx.store.get();
    const phase = M.phaseOf(airing, now);
    const title = L.programTitle(airing);
    const canTune = ctx.canTune(channel);
    const failed = ctx.failed.asSet();
    const slot = phase === 'live' ? resolveSlot(channel, programs, now, failed) : null;
    const liveSlot = slot && slot.airing.start === airing.start ? slot : null;
    const timeline = airingTimeline(channel, programs, airing, LINEUP_COUNT_LIMIT);
    const reminderOn = hasReminder(s.reminders, channel.id, airing.start);
    // Kids mode: no outbound links and no sharing (text-only attribution, no calendar, share, reminders or print).
    const offers = M.guideOffers(s.kids);

    this.phase = phase;
    this.boundary =
      phase === 'upcoming' ? airing.start : phase === 'live' ? Math.min(airing.end, liveSlot?.episodeEnd ?? airing.end) : Infinity;
    const titleEl = this.handle?.root.querySelector('.sheet__title');
    if (titleEl) setText(titleEl, title);

    // --- main column: what / where / when
    this.stateEl = h('span', {
      class: ['badge', 'guide-detail__state', phase === 'live' ? 'badge--live' : phase === 'upcoming' ? 'badge--mint' : null],
      text: L.phaseText(airing, now),
    });
    const category = ctx.grade.category(channel.category);
    const meta = h(
      'div',
      { class: 'guide-detail__meta' },
      h(
        'span',
        { class: 'guide-detail__channel', style: { '--cat-color': M.safeColor(category?.color) ?? undefined } },
        h('span', { class: 'guide-detail__dot', attrs: { 'aria-hidden': 'true' } }),
        L.channelLine(channel),
      ),
      this.stateEl,
    );
    const when = h(
      'p',
      { class: 'guide-detail__when' },
      icon('clock'),
      h('time', { attrs: { datetime: new Date(airing.start).toISOString() }, text: L.whenRange(airing, now) }),
      h('span', { class: 'subtle', text: `· ${L.spanLabel(airing.end - airing.start)}` }),
    );
    const heroEpisode = liveSlot?.episode ?? timeline[0]?.episode;
    const hero = heroEpisode ? this.hero(heroEpisode, phase === 'live' && canTune, title) : null;
    const description = tx(airing.program.description);

    const main = h(
      'div',
      { class: 'guide-detail__main' },
      hero,
      meta,
      when,
      description ? h('p', { class: 'guide-detail__desc', text: description }) : null,
      this.credit(airing, offers.creatorLink),
      offers.reminders && reminderOn && phase === 'upcoming' ? this.reminderBox() : null,
      offers.share ? this.shareBox() : null,
    );

    // --- side column: line-up, next airings, calendar
    const aside = h(
      'div',
      { class: 'guide-detail__aside' },
      this.lineup(timeline, now, failed, liveSlot, offers.youtubeLinks),
      this.nextAirings(channel, airing, title, now, s.reminders, offers.reminders),
      phase === 'past' || !offers.calendar ? null : this.calendar(channel, airing, title),
      offers.print ? this.printDay(channel, airing) : null,
    );
    this.content.replaceChildren(main, aside);

    // --- footer actions
    const fav = s.favorites.includes(channel.id);
    const buttons: HTMLElement[] = [
      h(
        'button',
        {
          class: ['btn', 'btn--ghost', 'guide-detail__fav', fav && 'is-on'],
          type: 'button',
          dataset: { fid: 'fav' },
          on: { click: () => this.actions.toggleFavorite(channel.id) },
        },
        icon(fav ? 'starFilled' : 'star'),
        t(fav ? 'guide.detail.faved' : 'guide.detail.fav'),
      ),
    ];
    if (offers.share) {
      buttons.push(
        h(
          'button',
          { class: 'btn btn--ghost', type: 'button', dataset: { fid: 'share' }, on: { click: () => void this.share() } },
          icon('share'),
          t('guide.detail.share'),
        ),
      );
    }
    // The viewer's own channel: edit it in the builder (which has no entry points in kids mode).
    if (channel.user === true && offers.editChannel) {
      buttons.push(
        h(
          'button',
          { class: 'btn btn--ghost', type: 'button', dataset: { fid: 'edit' }, on: { click: () => this.editChannel() } },
          icon('edit'),
          t('guide.detail.editChannel'),
        ),
      );
    }
    if (phase === 'live' && canTune) {
      buttons.push(
        h(
          'button',
          { class: 'btn btn--primary', type: 'button', dataset: { fid: 'watch' }, on: { click: () => this.watchNow() } },
          icon('play'),
          t('guide.detail.watchNow'),
        ),
      );
    } else if (offers.reminders && phase === 'upcoming' && canRemind(airing.start, now)) {
      buttons.push(
        h(
          'button',
          {
            class: ['btn', reminderOn ? 'btn--outline' : 'btn--primary', 'guide-detail__remind'],
            type: 'button',
            dataset: { fid: 'remind' },
            on: { click: () => this.actions.toggleReminder(channel.id, airing.start) },
          },
          icon(reminderOn ? 'bellFilled' : 'bell'),
          t(reminderOn ? 'guide.detail.reminding' : 'guide.detail.remind'),
        ),
      );
    }
    this.footer.replaceChildren(...buttons);
  }

  /** Thumbnail of the episode on air (or the first one). On air, it is a "watch now" button. */
  private hero(episode: Episode, playable: boolean, title: string): HTMLElement | null {
    const img = thumbImage(episode, 'guide-detail__thumb');
    if (!img) return null;
    if (!playable) return h('div', { class: 'guide-detail__hero' }, img);
    return h(
      'button',
      {
        class: 'guide-detail__hero is-playable',
        type: 'button',
        attrs: { 'aria-label': t('guide.detail.thumbWatch', title) },
        dataset: { fid: 'hero' },
        on: { click: () => this.watchNow() },
      },
      img,
      h('span', { class: 'guide-detail__play', attrs: { 'aria-hidden': 'true' } }, icon('play')),
    );
  }

  /** Attribution: the videos come from YouTube, by this creator (linked, except in kids mode: text only). */
  private credit(airing: Airing, link: boolean): HTMLElement {
    const creator = airing.program.creator?.trim();
    const url = link ? M.safeHttpUrl(airing.program.creatorUrl) : null;
    return h(
      'p',
      { class: 'guide-detail__credit' },
      icon('play'),
      creator
        ? [
            `${t('guide.yt.videos')} · `,
            url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: creator, dataset: { fid: 'creator' } }) : creator,
          ]
        : t('guide.yt.videos'),
    );
  }

  private lineup(timeline: TimelineEntry[], now: number, failed: ReadonlySet<string>, live: LiveSlot | null, links: boolean): HTMLElement | null {
    if (!timeline.length) return null;
    const shown = timeline.slice(0, LINEUP_MAX);
    const more = timeline.length - shown.length;
    return h(
      'section',
      { class: 'guide-detail__section', attrs: { 'aria-labelledby': 'guide-detail-lineup' } },
      h('h3', { class: 'guide-detail__h', id: 'guide-detail-lineup', text: t('guide.detail.lineup') }),
      h('ol', { class: 'guide-detail__lineup' }, ...shown.map((entry, i) => this.lineupItem(entry, i, now, failed, live, links))),
      more > 0 ? h('p', { class: 'guide-detail__more subtle', text: t('guide.detail.lineupMore', more) }) : null,
    );
  }

  /** One episode of the line-up, with "Ver no YouTube" (kids mode: the title alone, no outbound link). */
  private lineupItem(entry: TimelineEntry, index: number, now: number, failed: ReadonlySet<string>, live: LiveSlot | null, links: boolean): HTMLElement {
    const ep = entry.episode;
    const onAir = !!live && entry.start <= now && now < entry.end;
    const broken = failed.has(ep.id);
    const seconds = onAir && !ep.live ? (now - entry.start) / 1000 : undefined;
    const url = links ? M.watchUrl(ep.id, seconds) : null;
    const epTitle = ep.title?.trim() || t('guide.yt.video');
    const length = ep.live ? t('guide.detail.liveStream') : ep.duration > 0 ? formatDuration(ep.duration) : '';
    return h(
      'li',
      { class: ['guide-detail__ep', onAir && 'is-on-air', broken && 'is-broken'], attrs: { 'aria-current': onAir ? 'time' : null } },
      h('span', { class: 'guide-detail__ep-time', text: L.clock(entry.start) }),
      h('span', { class: 'guide-detail__ep-media' }, thumbImage(ep, 'guide-detail__ep-thumb', 96, 54)),
      h(
        'span',
        { class: 'guide-detail__ep-info' },
        h('span', { class: 'guide-detail__ep-title', text: epTitle }),
        h(
          'span',
          { class: 'guide-detail__ep-meta' },
          length ? h('span', { text: length }) : null,
          onAir ? h('span', { class: 'badge badge--live', text: t('guide.detail.onAir') }) : null,
          broken ? h('span', { class: 'badge', text: t('guide.detail.unavailable') }) : null,
        ),
      ),
      url
        ? h(
            'a',
            {
              class: 'guide-detail__ep-link btn btn--ghost btn--sm',
              href: url,
              target: '_blank',
              rel: 'noopener noreferrer',
              attrs: { 'aria-label': t('guide.yt.seeTitle', epTitle) },
              dataset: { fid: `ep:${index}` },
            },
            icon('external'),
            h('span', { class: 'guide-detail__ep-link-text', text: t('guide.yt.see') }),
          )
        : null,
    );
  }

  /** "Próximas exibições", each with a reminder bell when it is upcoming (not in kids mode). */
  private nextAirings(channel: Channel, airing: Airing, title: string, now: number, reminders: readonly string[], bells: boolean): HTMLElement {
    const list = M.nextAirings(channel, this.ctx.grade.programs(), airing, now);
    return h(
      'section',
      { class: 'guide-detail__section', attrs: { 'aria-labelledby': 'guide-detail-next' } },
      h('h3', { class: 'guide-detail__h', id: 'guide-detail-next', text: t('guide.detail.next') }),
      list.length
        ? h(
            'ul',
            { class: 'guide-detail__next' },
            ...list.map((a) => {
              const phase = M.phaseOf(a, now);
              const whenText = L.whenRange(a, now);
              const on = hasReminder(reminders, channel.id, a.start);
              return h(
                'li',
                { class: 'guide-detail__next-item' },
                h(
                  'button',
                  {
                    class: 'guide-detail__next-open',
                    type: 'button',
                    attrs: { 'aria-label': t('guide.detail.openAiring', whenText) },
                    dataset: { fid: `next:${a.start}` },
                    on: { click: () => this.show(a) },
                  },
                  icon('calendar'),
                  h('span', { class: 'guide-detail__next-when', text: whenText }),
                  phase === 'live' ? h('span', { class: 'badge badge--live', text: t('guide.detail.onAir') }) : null,
                ),
                bells && phase === 'upcoming'
                  ? h(
                      'button',
                      {
                        class: ['icon-btn', 'guide-detail__bell', on && 'is-on'],
                        type: 'button',
                        attrs: { 'aria-pressed': String(on), 'aria-label': t('guide.reminder.toggle', title, whenText) },
                        dataset: { fid: `bell:${a.start}` },
                        on: { click: () => this.actions.toggleReminder(channel.id, a.start) },
                      },
                      icon(on ? 'bellFilled' : 'bell'),
                    )
                  : null,
              );
            }),
          )
        : h('p', { class: 'subtle', text: t('guide.detail.noNext') }),
    );
  }

  private calendar(channel: Channel, airing: Airing, title: string): HTMLElement {
    const event = this.calendarEvent(channel, airing, title);
    return h(
      'section',
      { class: 'guide-detail__section', attrs: { 'aria-labelledby': 'guide-detail-cal' } },
      h('h3', { class: 'guide-detail__h', id: 'guide-detail-cal', text: t('guide.detail.calendar') }),
      h(
        'div',
        { class: 'guide-detail__row' },
        h(
          'button',
          { class: 'btn btn--outline btn--sm', type: 'button', dataset: { fid: 'ics' }, on: { click: () => this.downloadIcs(event) } },
          icon('download'),
          t('guide.detail.ics'),
        ),
        h(
          'a',
          {
            class: 'btn btn--outline btn--sm',
            href: googleCalendarUrl(event),
            target: '_blank',
            rel: 'noopener noreferrer',
            dataset: { fid: 'gcal' },
          },
          icon('calendar'),
          t('guide.detail.google'),
        ),
      ),
    );
  }

  /** "Imprimir programação do dia": the whole day of this airing's channel, in the channel's own calendar. */
  private printDay(channel: Channel, airing: Airing): HTMLElement {
    return h(
      'section',
      { class: 'guide-detail__section', attrs: { 'aria-labelledby': 'guide-detail-print' } },
      h('h3', { class: 'guide-detail__h', id: 'guide-detail-print', text: t('guide.detail.daySchedule') }),
      h(
        'div',
        { class: 'guide-detail__row' },
        h(
          'button',
          {
            class: 'btn btn--outline btn--sm',
            type: 'button',
            dataset: { fid: 'print' },
            on: {
              click: () =>
                printAgenda({ channelId: channel.id, dayOffset: dayOffsetOfKey(airing.dateKey, this.ctx.now(), channel.timezone) }),
            },
          },
          icon('print'),
          t('guide.print'),
        ),
      ),
    );
  }

  /** Shown while a reminder is set: how it works + the opt-in for system notifications. */
  private reminderBox(): HTMLElement {
    const permission = systemNotificationPermission();
    const parts: HTMLElement[] = [h('p', { class: 'guide-detail__hint', text: t('guide.detail.remindHint') })];
    if (permission !== 'unsupported') {
      if (systemNotificationsOn()) {
        parts.push(
          h(
            'p',
            { class: 'guide-detail__notify' },
            icon('check'),
            h('span', { text: t('guide.detail.notifyOn') }),
            h(
              'button',
              {
                class: 'btn btn--ghost btn--sm',
                type: 'button',
                dataset: { fid: 'notify-off' },
                on: {
                  click: () => {
                    disableSystemNotifications();
                    this.rerender();
                  },
                },
              },
              t('guide.detail.notifyOff'),
            ),
          ),
        );
      } else if (permission === 'denied') {
        parts.push(h('p', { class: 'guide-detail__hint subtle', text: t('guide.detail.notifyDenied') }));
      } else {
        parts.push(
          h(
            'button',
            { class: 'btn btn--outline btn--sm', type: 'button', dataset: { fid: 'notify-on' }, on: { click: () => void this.enableNotify() } },
            icon('bell'),
            t('guide.detail.notifyEnable'),
          ),
        );
      }
    }
    return h('div', { class: 'guide-detail__reminder', attrs: { role: 'note' } }, ...parts);
  }

  private shareBox(): HTMLElement | null {
    if (!this.shareFallback) return null;
    return h(
      'div',
      { class: 'field guide-detail__share' },
      h('label', { class: 'field__label', attrs: { for: 'guide-share-url' }, text: t('guide.detail.shareFallback') }),
      h('input', {
        class: 'input',
        id: 'guide-share-url',
        type: 'text',
        readOnly: true,
        value: this.shareFallback,
        dataset: { fid: 'share-url' },
        on: { focus: (e: Event) => (e.target as HTMLInputElement).select() },
      }),
    );
  }

  // ------------------------------------------------------------------------------------------------ actions

  /** Show another airing (e.g. a "próxima exibição") in the same sheet. */
  private show(airing: Airing): void {
    this.airing = airing;
    this.shareFallback = null;
    this.render();
    this.handle?.root.scrollTo({ top: 0 });
    this.focusFirst();
  }

  /** Open the builder on this channel. It opens on top first, so the player stays in standby (no re-tune churn). */
  private editChannel(): void {
    const channel = this.channel;
    if (!channel) return;
    this.ctx.bus.emit('ui:open', { sheet: 'builder', data: { channelId: channel.id } });
    this.close();
  }

  private watchNow(): void {
    const channel = this.channel;
    if (!channel) return;
    // Tune while the player is still in standby, then close: it resumes straight on the new channel.
    this.actions.tune(channel.id);
    this.close();
  }

  private calendarEvent(channel: Channel, airing: Airing, title: string): CalendarEvent {
    const description = tx(airing.program.description);
    return {
      uid: icsUid(channel.id, airing.start),
      start: airing.start,
      end: airing.end,
      title,
      description: [description, t('guide.detail.icsDescription', L.channelLine(channel))].filter(Boolean).join('\n\n'),
      location: t('guide.detail.icsLocation', channel.number, L.channelName(channel)),
      url: M.shareUrl(location.href, channel.number, airing.start),
    };
  }

  private downloadIcs(event: CalendarEvent): void {
    const ics = buildIcs(event, { now: this.ctx.now(), alarmMinutes: ICS_ALARM_MIN });
    const href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    const a = h('a', { href, download: icsFileName(event.title, event.start), hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
  }

  private async share(): Promise<void> {
    const channel = this.channel;
    const airing = this.airing;
    if (!channel || !airing || !M.guideOffers(this.ctx.store.get().kids).share) return;
    const title = L.programTitle(airing);
    const url = M.shareUrl(location.href, channel.number, airing.start);
    // The message travels without the guide's "horários em X" note: the channel's own clock, with the zone named.
    const text = t('guide.detail.shareText', title, L.channelLine(channel), L.sharedWhen(airing.start, channel.timezone));
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast(t('common.copied'), { icon: 'link' });
    } catch {
      this.shareFallback = url;
      this.rerender();
      if (this.handle) focusFid(this.handle.root, 'share-url');
      else toast(t('guide.detail.shareFailed'), { icon: 'alert' });
    }
  }

  private async enableNotify(): Promise<void> {
    // Never a permission prompt in kids mode (the button is not shown there either).
    if (!M.guideOffers(this.ctx.store.get().kids).reminders) return;
    const result = await enableSystemNotifications();
    if (result === 'granted') toast(t('guide.detail.notifyEnabled'), { icon: 'check' });
    else if (result === 'denied') toast(t('guide.detail.notifyDenied'), { icon: 'alert' });
    this.rerender();
  }
}
