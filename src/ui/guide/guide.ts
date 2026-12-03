/**
 * TV guide (EPG) — mount and wiring.
 *
 * The guide is a pure view of the scheduler: for each visible channel it asks `airingsInRange` for the
 * selected day and draws it either as a timeline grid (desktop/TV) or as "what's on now" cards (phones,
 * kids mode). It also owns the program detail sheet, reminders and the `?em=` deep link.
 *
 * Day tabs follow the channels' own zone (the schedule's calendar); the time labels follow the "Meu fuso"
 * preference (`guideTimeZone`): the channels' zone by default, or the device's (timeZoneLogic.ts).
 *
 *   guide.ts     wiring: store/bus subscriptions, render orchestration, tune/favorite/reminder/print actions
 *   toolbar.ts   title, "Agora", time navigation, zoom, view toggle, print, "Meu fuso", day tabs, filters
 *   grid.ts      timeline grid (virtualized horizontally, WAI-ARIA grid)
 *   list.ts      cards ("Agora") + expandable day list
 *   detail.ts    program sheet (line-up, next airings, calendar, share)
 *   model.ts     pure layout/time logic (tested)        reminders.ts  pure reminder rules (tested)
 *   ics.ts       .ics + Google Calendar link (tested)   reminderEngine.ts  toasts / opt-in notifications
 *   timeZoneLogic.ts  label zone, zone names (tested)  ../print/agenda.ts  "Imprimir programação do dia"
 */
import './guide.css';
import './strings';

import type { AppContext } from '../../app/context';
import { localTimeZone } from '../../core/time';
import { onLangChange, t } from '../../i18n';
import { storage, type AppState } from '../../state/store';
import type { Channel } from '../../types';
import { h, setAttr } from '../dom';
import { icon } from '../icons';
import { hasOpenSheet, toast } from '../overlay';
import { printAgenda } from '../print/agenda';
import { DetailSheet } from './detail';
import { GridView, type ScrollRequest } from './grid';
import * as L from './labels';
import { ListView } from './list';
import * as M from './model';
import { ReminderEngine } from './reminderEngine';
import { canRemind, reminderKey, toggleReminder } from './reminders';
import * as Z from './timeZoneLogic';
import { Toolbar, type ToolbarState, type ZoneToggle } from './toolbar';
import { IDS, revealPlayer, scrollPageTo } from './util';

const ZOOM_KEY = 'chiquinhatv:guide:zoom';
/** 'auto' view = list below this width. */
const NARROW_QUERY = '(max-width: 719.98px)';
/** TV mode draws the timeline a bit wider (10-foot UI). */
const TV_ZOOM_FACTOR = 1.25;

export function mountGuide(root: HTMLElement, ctx: AppContext): void {
  new Guide(root, ctx);
}

type Mode = 'loading' | 'empty' | 'grid' | 'list';

class Guide {
  private readonly toolbar: Toolbar;
  private readonly body: HTMLElement;
  private readonly gridHelp: HTMLElement;
  private readonly rowHint: HTMLElement;
  private readonly detail: DetailSheet;
  private readonly reminders: ReminderEngine;
  private readonly narrow: MediaQueryList | null;
  private grid: GridView | null = null;
  private list: ListView | null = null;
  private mode: Mode = 'loading';
  private zoom: M.Zoom = M.normalizeZoom(storage.read<unknown>(ZOOM_KEY, M.DEFAULT_ZOOM));
  private today: M.DayRange | null = null;
  /** Last toolbar state and channels shown (the print label follows the tuned channel without a full render). */
  private toolbarState: ToolbarState | null = null;
  private shown: Channel[] = [];
  private loaded = false;
  /** Scroll to apply on the next render (set before changing the day from code). */
  private pendingScroll: ScrollRequest | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly ctx: AppContext,
  ) {
    this.toolbar = new Toolbar({
      now: () => this.goToNow(),
      shift: (dir) => this.shift(dir),
      zoom: (z) => this.setZoom(z),
      view: (v) => ctx.store.set({ guideView: v }),
      day: (offset) => this.setDay(offset),
      category: (category) => ctx.store.set({ category }),
      lang: (langFilter) => ctx.store.set({ langFilter }),
      calm: () => ctx.store.set({ calmOnly: !ctx.store.get().calmOnly }),
      zone: (pref) => ctx.store.set({ guideTimeZone: pref }),
      print: () => this.print(),
    });
    this.body = h('div', { class: 'guide__body', id: IDS.body, attrs: { role: 'tabpanel' } });
    this.gridHelp = h('p', { class: 'visually-hidden', id: IDS.gridHelp });
    this.rowHint = h('p', { class: 'visually-hidden', id: IDS.rowHint });
    this.detail = new DetailSheet(ctx, {
      tune: (id) => this.tune(id),
      toggleFavorite: (id) => this.toggleFavorite(id),
      toggleReminder: (id, start) => this.toggleReminder(id, start),
      closed: () => this.afterSheet(),
    });
    this.reminders = new ReminderEngine(ctx, (id) => this.tune(id));
    this.narrow = typeof matchMedia === 'function' ? matchMedia(NARROW_QUERY) : null;

    root.classList.add('guide');
    setAttr(root, 'aria-labelledby', IDS.title);
    root.replaceChildren(this.toolbar.el, this.body, this.gridHelp, this.rowHint);
    this.applyStaticText();

    this.subscribe();
    if (ctx.grade.loaded) this.onGrade();
    else this.render();
  }

  // ------------------------------------------------------------------------------------------------ wiring

  private subscribe(): void {
    const { store, bus } = this.ctx;
    bus.on('grade:changed', () => this.onGrade());
    bus.on('tick', ({ now }) => this.onTick(now));
    bus.on('guide:open', ({ channelId, start }) => {
      this.detail.open(channelId, start);
    });
    bus.on('guide:focus-now', () => this.focusNow());

    // Filters, mode and layout preferences → full render.
    store.select(
      (s) => [s.category, s.langFilter, s.calmOnly, s.kids, s.guideView, s.tvMode, s.favorites],
      () => this.render(),
    );
    store.select(
      (s) => s.guideDay,
      () => {
        const scroll = this.pendingScroll ?? undefined;
        this.pendingScroll = null;
        this.render(scroll);
      },
    );
    store.select(
      (s) => s.reminders,
      () => {
        this.render();
        this.detail.refresh();
      },
    );
    store.select(
      (s) => [s.favorites, s.kids],
      () => this.detail.refresh(),
    );
    store.select(
      (s) => s.channelId,
      (id) => {
        this.grid?.setTuned(id);
        this.list?.setTuned(id);
        this.refreshPrintLabel();
      },
    );
    // "Meu fuso": only the labels change (the views re-render with the new label zone).
    store.select(
      (s) => s.guideTimeZone,
      () => {
        this.render();
        this.detail.refresh();
      },
    );
    onLangChange(() => {
      this.applyStaticText();
      this.render();
      this.detail.refresh();
    });
    this.narrow?.addEventListener('change', () => this.render());
  }

  private applyStaticText(): void {
    this.gridHelp.textContent = t('guide.gridHelp');
    this.rowHint.textContent = t('guide.rowHint');
  }

  private onGrade(): void {
    const first = !this.loaded;
    this.loaded = true;
    this.render();
    if (first) this.openDeepLink();
    else this.detail.refresh();
  }

  private onTick(now: number): void {
    if (!this.loaded) return;
    // Midnight (or a clock correction) changed what "today" is: rebuild the tabs and the view.
    if (this.today && (now >= this.today.end || now < this.today.start)) {
      this.render(this.ctx.store.get().guideDay === 0 ? { t: now, ratio: 0.25 } : undefined);
    } else if (this.mode === 'grid') this.grid?.tick(now);
    else if (this.mode === 'list') this.list?.tick(now);
    this.detail.tick(now);
    this.reminders.check(now);
  }

  // ------------------------------------------------------------------------------------------------ render

  private maxDays(s: AppState): number {
    return s.kids ? M.KIDS_GUIDE_DAYS : M.GUIDE_DAYS;
  }

  private hourPx(s: AppState): number {
    return Math.round(this.zoom * (s.tvMode ? TV_ZOOM_FACTOR : 1));
  }

  private render(scroll?: ScrollRequest): void {
    const { ctx } = this;
    const s = ctx.store.get();
    const now = ctx.now();
    const maxDays = this.maxDays(s);
    const dayOffset = M.clamp(Math.round(s.guideDay) || 0, 0, maxDays - 1);
    if (dayOffset !== s.guideDay) {
      // Out of range (e.g. kids mode only has two days): the guideDay subscription renders again.
      ctx.store.set({ guideDay: dayOffset });
      return;
    }
    const channelZone = this.channelZone();
    const deviceZone = localTimeZone();
    L.setLabelZone(Z.labelZoneFor(s.guideTimeZone, channelZone, deviceZone));
    const days = M.dayRanges(now, maxDays, channelZone);
    const day = days[dayOffset]!;
    this.today = days[0]!;
    this.root.classList.toggle('guide--kids', s.kids);

    const ready = this.loaded && ctx.grade.loaded;
    const all = ready ? ctx.grade.channels() : [];
    const channels = ready ? M.guideChannels(all, s) : [];
    const view = M.resolveView(s.guideView, this.narrow?.matches ?? false, s.kids);
    const categories = ready ? M.categoryOptions(ctx.grade.grade.categories, all, s.category) : [];

    this.shown = channels;
    this.toolbarState = {
      days,
      day: dayOffset,
      view,
      zoom: this.zoom,
      kids: s.kids,
      ready,
      categories,
      category: s.category,
      langFilter: s.langFilter,
      calmOnly: s.calmOnly,
      zone: ready && !s.kids ? this.zoneToggle(s, channelZone, deviceZone, now) : null,
      print: ready && !s.kids ? this.printLabel(channels) : null,
    };
    this.toolbar.update(this.toolbarState);
    setAttr(this.body, 'aria-labelledby', IDS.dayTab(dayOffset));

    if (!ready) {
      this.renderSkeleton();
      return;
    }
    if (!channels.length) {
      this.renderEmpty(all.length, s);
      return;
    }

    const common = {
      channels,
      day,
      now,
      tunedId: s.channelId,
      favorites: new Set(s.favorites),
      reminders: new Set(s.reminders),
    };
    if (view === 'grid') {
      const fresh = !this.grid;
      const grid = (this.grid ??= new GridView(ctx, {
        tune: (id) => this.tune(id),
        openDetail: (id, at) => this.detail.open(id, at),
        toggleFavorite: (id) => this.toggleFavorite(id),
        changeDay: (delta) => this.setDay(this.ctx.store.get().guideDay + delta),
        goToNow: (id) => this.focusNow(id, false),
      }));
      this.show(grid.el, 'grid');
      if (fresh && !scroll) scroll = { t: this.sameTimeOn(day, now), ratio: 0.25 };
      grid.update({ ...common, hourPx: this.hourPx(s) }, scroll);
    } else {
      const list = (this.list ??= new ListView(ctx, {
        tune: (id) => this.tune(id),
        openDetail: (id, at) => this.detail.open(id, at),
        toggleFavorite: (id) => this.toggleFavorite(id),
      }));
      this.show(list.el, 'list');
      list.update({ ...common, today: days[0]! });
    }
  }

  private show(el: HTMLElement, mode: Mode): void {
    this.mode = mode;
    this.body.dataset.mode = mode;
    if (this.body.firstElementChild !== el || this.body.childElementCount !== 1) this.body.replaceChildren(el);
  }

  private renderSkeleton(): void {
    const rows = Array.from({ length: 6 }, (_, i) =>
      h(
        'div',
        { class: 'guide__skel-row' },
        h('div', { class: 'skeleton guide__skel-chan' }),
        ...[34, 22, 44].map((w, j) => h('div', { class: 'skeleton guide__skel-cell', style: { flex: `${w + ((i * 7 + j * 5) % 13)}` } })),
      ),
    );
    const el = h(
      'div',
      { class: 'guide__skeleton', attrs: { 'aria-busy': 'true' } },
      h('p', { class: 'visually-hidden', attrs: { role: 'status' }, text: t('guide.loading') }),
      ...rows,
    );
    this.show(el, 'loading');
  }

  private renderEmpty(total: number, s: AppState): void {
    const { store, bus } = this.ctx;
    let title: string;
    let text: string;
    let action: HTMLElement | null = null;
    if (!total || s.kids) {
      title = t('guide.empty.noneTitle');
      text = t(s.kids ? 'guide.empty.kidsText' : 'guide.empty.noneText');
      if (!s.kids) {
        action = h(
          'button',
          { class: 'btn btn--primary', type: 'button', on: { click: () => bus.emit('ui:open', { sheet: 'builder' }) } },
          icon('plus'),
          t('guide.empty.create'),
        );
      }
    } else if (s.category === 'favorites' && !s.favorites.length) {
      title = t('guide.empty.favTitle');
      text = t('guide.empty.favText');
      action = h(
        'button',
        { class: 'btn btn--primary', type: 'button', on: { click: () => store.set({ category: 'all' }) } },
        t('guide.empty.seeAll'),
      );
    } else {
      title = t('guide.empty.title');
      text = t('guide.empty.text');
      action = h(
        'button',
        {
          class: 'btn btn--primary',
          type: 'button',
          on: { click: () => store.set({ category: 'all', langFilter: 'all', calmOnly: false }) },
        },
        icon('close'),
        t('guide.empty.clear'),
      );
    }
    const el = h(
      'div',
      { class: 'guide__empty card', attrs: { role: 'status' } },
      h('span', { class: 'guide__empty-art', attrs: { 'aria-hidden': 'true' } }, icon(s.category === 'favorites' ? 'star' : 'tv')),
      h('h3', { class: 'guide__empty-title', text: title }),
      h('p', { class: 'muted', text }),
      action,
    );
    this.show(el, 'empty');
  }

  // ------------------------------------------------------------------------------------------------ time zones

  /** Zone of the day tabs and of the schedule: the curated channels' own (America/Sao_Paulo). */
  private channelZone(): string {
    return Z.guideChannelZone(this.ctx.grade.loaded ? this.ctx.grade.channels() : []);
  }

  /** "Horário de Brasília | Meu horário (UTC−4)", only when the device reads another wall clock. */
  private zoneToggle(s: AppState, channelZone: string, deviceZone: string, now: number): ZoneToggle | null {
    if (!Z.zonesDiffer(channelZone, deviceZone, now, M.GUIDE_DAYS)) return null;
    return {
      pref: Z.normalizeGuideTimeZone(s.guideTimeZone),
      channel: L.zoneName(channelZone, now),
      device: L.myZoneName(deviceZone, now),
      note: L.zoneNote(L.labelZone(), now),
    };
  }

  // ------------------------------------------------------------------------------------------------ navigation

  /** Same wall-clock time as `now`, on another day. */
  private sameTimeOn(day: M.DayRange, now: number): number {
    return this.today ? M.sameTimeOnDay(now, M.toWindow(this.today), M.toWindow(day)) : M.clamp(now, day.start, day.end - 1);
  }

  private setDay(offset: number): void {
    const s = this.ctx.store.get();
    const next = M.clamp(offset, 0, this.maxDays(s) - 1);
    if (next !== s.guideDay) this.ctx.store.set({ guideDay: next });
  }

  private goToNow(): void {
    const { store } = this.ctx;
    const now = this.ctx.now();
    if (store.get().guideDay !== 0) {
      this.pendingScroll = { t: now, ratio: 0.25 };
      store.set({ guideDay: 0 });
    }
    if (this.mode === 'grid') this.grid?.focusNow(store.get().channelId, { smooth: true });
    else if (this.mode === 'list') this.list?.focusChannel(store.get().channelId, false);
  }

  /** ← → by 2 h; at the edge of a day continue on the neighbouring day. */
  private shift(dir: -1 | 1): void {
    if (this.mode !== 'grid' || !this.grid || this.grid.shift(dir)) return;
    const s = this.ctx.store.get();
    const target = s.guideDay + dir;
    if (target < 0 || target >= this.maxDays(s)) return;
    const day = M.dayRange(this.ctx.now(), target, this.channelZone());
    this.pendingScroll = dir > 0 ? { t: day.start, ratio: 0 } : { t: day.end, ratio: 1 };
    this.ctx.store.set({ guideDay: target });
  }

  private setZoom(zoom: M.Zoom): void {
    if (zoom === this.zoom) return;
    const center = this.grid?.centerTime() ?? null;
    this.zoom = zoom;
    storage.write(ZOOM_KEY, zoom);
    this.render(center !== null ? { t: center, ratio: 0.5 } : undefined);
  }

  /** `guide:focus-now`: today, scrolled to now, the tuned channel focused. */
  /** Today, at the current time, with the focus on `channelId`'s row (default: the tuned channel). */
  private focusNow(channelId: string | null = this.ctx.store.get().channelId, revealGuide = true): void {
    if (!this.loaded) return;
    const { store } = this.ctx;
    if (store.get().guideDay !== 0) {
      this.pendingScroll = { t: this.ctx.now(), ratio: 0.25 };
      store.set({ guideDay: 0 });
    }
    if (revealGuide) scrollPageTo(this.root, true);
    if (this.mode === 'grid') this.grid?.focusNow(channelId, { focus: true });
    else if (this.mode === 'list') this.list?.focusChannel(channelId, true);
  }

  /** After the sheet closes: if the element that opened it was re-rendered meanwhile, refocus its twin. */
  private afterSheet(): void {
    if (hasOpenSheet()) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    if (this.mode === 'grid') this.grid?.restoreFocus();
    else if (this.mode === 'list') this.list?.restoreFocus();
  }

  /**
   * `?em=<ms|ISO>&canal=<n|id>` opens that airing's details once the grade is loaded. An ISO time without an offset is
   * read on the schedule's clock (the day tabs' zone), so a hand-written link means the same airing for everyone.
   */
  private openDeepLink(): void {
    const link = M.parseDeepLink(location.search, this.channelZone());
    if (!link) return;
    try {
      history.replaceState(history.state, '', M.withoutInstant(location.href));
    } catch {}
    const { ctx } = this;
    const tuned = ctx.store.get().channelId;
    const channel = link.channel ? M.findChannel(ctx.grade.channels(), link.channel) : tuned ? ctx.grade.channel(tuned) : undefined;
    if (!channel) {
      toast(t('guide.detail.notFound'), { icon: 'info' });
      return;
    }
    // Show the same day in the guide when it is within the days on offer.
    const s = ctx.store.get();
    const offset = M.dayOffsetOf(link.at, ctx.now(), this.channelZone());
    if (offset >= 0 && offset < this.maxDays(s) && offset !== s.guideDay) {
      this.pendingScroll = { t: link.at, ratio: 0.25 };
      ctx.store.set({ guideDay: offset });
    } else if (offset === s.guideDay && this.mode === 'grid') {
      this.grid?.scrollToTime(link.at);
    }
    this.detail.open(channel.id, link.at);
  }

  // ------------------------------------------------------------------------------------------------ actions

  /** The channel printed by the toolbar button: the tuned one, else the first one shown. */
  private printTarget(channels: readonly Channel[]): Channel | undefined {
    const tuned = this.ctx.store.get().channelId;
    const channel = tuned ? this.ctx.grade.channel(tuned) : undefined;
    return channel && this.ctx.canTune(channel) ? channel : channels[0];
  }

  private printLabel(channels: readonly Channel[]): string | null {
    const target = this.printTarget(channels);
    return target ? t('guide.printFor', L.channelLine(target)) : null;
  }

  private refreshPrintLabel(): void {
    const state = this.toolbarState;
    if (!state?.print) return;
    const print = this.printLabel(this.shown);
    if (print === state.print) return;
    this.toolbarState = { ...state, print };
    this.toolbar.update(this.toolbarState);
  }

  /** Toolbar "Imprimir": the selected day of the tuned channel (counted in that channel's own calendar). */
  private print(): void {
    const { ctx } = this;
    const s = ctx.store.get();
    if (s.kids || !ctx.grade.loaded) return;
    const target = this.printTarget(M.guideChannels(ctx.grade.channels(), s));
    if (!target) return;
    const now = ctx.now();
    const day = M.dayRange(now, s.guideDay, this.channelZone());
    printAgenda({ channelId: target.id, dayOffset: M.dayOffsetOf(day.start + 12 * M.HOUR, now, target.timezone) });
  }

  /** Tune from the guide (respects kids mode) and bring the player back on screen. */
  private tune(channelId: string): void {
    const { ctx } = this;
    const channel = ctx.grade.channel(channelId);
    if (!channel) return;
    if (!ctx.canTune(channel)) {
      toast(t('guide.kidsBlocked'), { icon: 'lock' });
      return;
    }
    // Same channel: this click is the user gesture that resumes live playback (e.g. after a pause).
    if (ctx.store.get().channelId === channelId) ctx.player.goLive();
    else ctx.tune(channelId);
    revealPlayer();
  }

  private toggleFavorite(channelId: string): void {
    const { store } = this.ctx;
    const channel = this.ctx.grade.channel(channelId);
    if (!channel) return;
    const favorites = store.get().favorites;
    const on = !favorites.includes(channelId);
    store.set({ favorites: on ? [...favorites, channelId] : favorites.filter((id) => id !== channelId) });
    const name = L.channelName(channel);
    toast(on ? t('guide.favAdded', name) : t('guide.favRemoved', name), { icon: on ? 'check' : 'info' });
  }

  private toggleReminder(channelId: string, start: number): void {
    const { store } = this.ctx;
    const channel = this.ctx.grade.channel(channelId);
    // Kids mode offers no reminders (the sheet shows no bell); never change them from there.
    if (!channel || !M.guideOffers(store.get().kids).reminders) return;
    const key = reminderKey(channelId, start);
    const list = store.get().reminders;
    const adding = !list.includes(key);
    if (adding && !canRemind(start, this.ctx.now())) return;
    store.set({ reminders: toggleReminder(list, key) });
    if (adding) {
      const airing = M.airingAtTime(channel, this.ctx.grade.programs(), start);
      toast(t('guide.reminder.set', airing ? L.programTitle(airing) : L.channelName(channel)), { icon: 'bell' });
    } else {
      toast(t('guide.reminder.unset'), { icon: 'info' });
    }
  }
}
