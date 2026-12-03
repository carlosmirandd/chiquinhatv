/**
 * Guide toolbar: title, "Agora", time navigation, zoom, view toggle, print, the "Meu fuso" toggle, day tabs and
 * filters. Kids mode keeps only the title and a simple set of day tabs.
 */
import { locale, t, tx } from '../../i18n';
import type { CategoryFilter } from '../../state/store';
import type { Category, Lang } from '../../types';
import { h, replace } from '../dom';
import { icon } from '../icons';
import * as L from './labels';
import { ZOOM_LEVELS, type DayRange, type GuideView, type Zoom } from './model';
import type { GuideTimeZone } from './timeZoneLogic';
import { IDS, focusFid, keepFocus } from './util';

/** "Horário de Brasília | Meu horário (UTC−4)": only when the device zone differs from the channels'. */
export interface ZoneToggle {
  pref: GuideTimeZone;
  /** "Horário de Brasília" */
  channel: string;
  /** "Meu horário (UTC−4)" */
  device: string;
  /** Abbreviation of the zone in use, said once: "horários em BRT". */
  note: string;
}

export interface ToolbarState {
  days: DayRange[];
  day: number;
  view: GuideView;
  zoom: Zoom;
  kids: boolean;
  /** Filters and view controls only make sense once the grade is loaded. */
  ready: boolean;
  categories: Category[];
  category: CategoryFilter;
  langFilter: 'all' | Lang;
  calmOnly: boolean;
  /** Null when the zones are the same (or in kids mode). */
  zone: ZoneToggle | null;
  /** Label of the print button ("Imprimir programação do dia: Canal 101 · …"); null hides it. */
  print: string | null;
}

export interface ToolbarActions {
  now(): void;
  shift(dir: -1 | 1): void;
  zoom(zoom: Zoom): void;
  view(view: GuideView): void;
  day(offset: number): void;
  category(category: CategoryFilter): void;
  lang(lang: 'all' | Lang): void;
  calm(): void;
  zone(pref: GuideTimeZone): void;
  print(): void;
}

export class Toolbar {
  readonly el: HTMLElement;
  private readonly title: HTMLElement;
  private readonly date: HTMLElement;
  private readonly zone: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly days: HTMLElement;
  private readonly filters: HTMLElement;
  private state: ToolbarState | null = null;

  constructor(private readonly actions: ToolbarActions) {
    this.title = h('h2', { class: 'guide__title', id: IDS.title });
    this.date = h('p', { class: 'guide__date' });
    this.zone = h('div', { class: 'segmented guide__zone', attrs: { role: 'group' }, hidden: true });
    this.controls = h('div', { class: 'guide__controls' });
    this.days = h('div', { class: 'guide__days', attrs: { role: 'tablist' } });
    this.filters = h('div', { class: 'guide__filters', attrs: { role: 'group' } });
    this.el = h(
      'div',
      { class: 'guide__toolbar' },
      h('div', { class: 'guide__top' }, h('div', { class: 'guide__heading' }, this.title, this.date, this.zone), this.controls),
      this.days,
      this.filters,
    );
    this.days.addEventListener('keydown', (e) => this.onTabsKey(e));
  }

  update(state: ToolbarState): void {
    this.state = state;
    keepFocus(this.el, () => {
      this.title.textContent = t('guide.title');
      const today = state.days[0];
      this.date.textContent = today ? L.dayLong(today) : '';
      if (state.zone) this.date.append(h('span', { class: 'guide__tz-note', text: ` · ${state.zone.note}` }));
      this.renderZone(state);
      this.renderControls(state);
      this.renderDays(state);
      this.renderFilters(state);
    });
  }

  private renderControls(s: ToolbarState): void {
    if (s.kids) {
      this.controls.replaceChildren();
      return;
    }
    const grid = s.view === 'grid' && s.ready;
    const nf = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
    replace(
      this.controls,
      h(
        'button',
        {
          class: 'btn btn--sm guide__now',
          type: 'button',
          title: t('guide.nowHint'),
          dataset: { fid: 'now' },
          on: { click: () => this.actions.now() },
        },
        icon('clock'),
        t('guide.now'),
      ),
      grid
        ? h(
            'div',
            { class: 'guide__timenav' },
            h(
              'button',
              {
                class: 'icon-btn',
                type: 'button',
                attrs: { 'aria-label': t('guide.earlier') },
                title: t('guide.earlier'),
                dataset: { fid: 'earlier' },
                on: { click: () => this.actions.shift(-1) },
              },
              icon('chevronLeft'),
            ),
            h(
              'button',
              {
                class: 'icon-btn',
                type: 'button',
                attrs: { 'aria-label': t('guide.later') },
                title: t('guide.later'),
                dataset: { fid: 'later' },
                on: { click: () => this.actions.shift(1) },
              },
              icon('chevronRight'),
            ),
          )
        : null,
      grid
        ? h(
            'div',
            { class: 'segmented guide__zoom', attrs: { role: 'group', 'aria-label': t('guide.zoom') } },
            ...ZOOM_LEVELS.map((z) => {
              const visible = `${nf.format(z / ZOOM_LEVELS[0])}×`;
              return h('button', {
                type: 'button',
                text: visible,
                title: t(`guide.zoom.${z}`),
                // The accessible name starts with the visible text ("2× — Ampliada"), so "click 2×" works.
                attrs: { 'aria-pressed': String(s.zoom === z), 'aria-label': L.namedControl(visible, t(`guide.zoom.${z}`)) },
                dataset: { fid: `zoom:${z}` },
                on: { click: () => this.actions.zoom(z) },
              });
            }),
          )
        : null,
      s.ready
        ? h(
            'div',
            { class: 'segmented guide__view', attrs: { role: 'group', 'aria-label': t('guide.view') } },
            ...(['grid', 'list'] as const).map((v) =>
              h(
                'button',
                {
                  type: 'button',
                  attrs: { 'aria-pressed': String(s.view === v) },
                  dataset: { fid: `view:${v}` },
                  on: { click: () => this.actions.view(v) },
                },
                icon(v),
                h('span', { class: 'guide__view-label', text: t(`guide.view.${v}`) }),
              ),
            ),
          )
        : null,
      s.ready && s.print
        ? h(
            'button',
            {
              class: 'icon-btn guide__print',
              type: 'button',
              title: t('guide.print'),
              attrs: { 'aria-label': s.print },
              dataset: { fid: 'print' },
              on: { click: () => this.actions.print() },
            },
            icon('print'),
          )
        : null,
    );
  }

  /** "Meu fuso": which zone the times are written in. Day tabs and the live position never change with it. */
  private renderZone(s: ToolbarState): void {
    const zone = s.kids ? null : s.zone;
    this.zone.hidden = !zone;
    if (!zone) {
      this.zone.replaceChildren();
      return;
    }
    this.zone.setAttribute('aria-label', t('guide.tz'));
    const option = (pref: GuideTimeZone, label: string) =>
      h('button', {
        type: 'button',
        text: label,
        attrs: { 'aria-pressed': String(zone.pref === pref) },
        dataset: { fid: `tz:${pref}` },
        on: { click: () => this.actions.zone(pref) },
      });
    this.zone.replaceChildren(option('channel', zone.channel), option('device', zone.device));
  }

  private renderDays(s: ToolbarState): void {
    this.days.setAttribute('aria-label', t('guide.days'));
    this.days.replaceChildren(
      ...s.days.map((day) => {
        const selected = day.offset === s.day;
        const short = L.dayShort(day);
        const date = L.dayNumber(day);
        return h(
          'button',
          {
            class: 'guide__day',
            id: IDS.dayTab(day.offset),
            type: 'button',
            tabIndex: selected ? 0 : -1,
            attrs: {
              role: 'tab',
              'aria-selected': String(selected),
              'aria-controls': IDS.body,
              'aria-label': t('guide.dayTab', short, L.dayLong(day)),
            },
            dataset: { fid: `day:${day.offset}`, offset: day.offset },
            on: { click: () => this.actions.day(day.offset) },
          },
          h('span', { class: 'guide__day-name', text: short }),
          h('span', { class: 'guide__day-date', text: date }),
        );
      }),
    );
  }

  private renderFilters(s: ToolbarState): void {
    this.filters.hidden = s.kids || !s.ready;
    if (this.filters.hidden) {
      this.filters.replaceChildren();
      return;
    }
    this.filters.setAttribute('aria-label', t('guide.filters'));
    const chip = (value: CategoryFilter, label: string, lead: Node | string | null) =>
      h(
        'button',
        {
          class: 'chip guide__chip',
          type: 'button',
          attrs: { 'aria-pressed': String(s.category === value) },
          dataset: { fid: `cat:${value}` },
          on: { click: () => this.actions.category(value) },
        },
        typeof lead === 'string' ? h('span', { class: 'guide__chip-emoji', attrs: { 'aria-hidden': 'true' }, text: lead }) : lead,
        label,
      );
    const langs: { value: 'all' | Lang; short: string; long: string }[] = [
      { value: 'all', short: t('guide.lang.all'), long: t('guide.lang.allLong') },
      { value: 'pt', short: t('guide.lang.pt'), long: t('guide.lang.ptLong') },
      { value: 'en', short: t('guide.lang.en'), long: t('guide.lang.enLong') },
    ];
    this.filters.replaceChildren(
      h(
        'div',
        { class: 'chips guide__cats', attrs: { role: 'group', 'aria-label': t('guide.categories') } },
        chip('all', t('cat.all'), null),
        chip('favorites', t('cat.favorites'), icon(s.category === 'favorites' ? 'starFilled' : 'star')),
        ...s.categories.map((c) => chip(c.id, tx(c.label), c.emoji || null)),
      ),
      h(
        'div',
        { class: 'guide__filter-end' },
        h(
          'div',
          { class: 'segmented guide__langs', attrs: { role: 'group', 'aria-label': t('guide.lang') } },
          ...langs.map((l) =>
            h('button', {
              type: 'button',
              text: l.short,
              title: l.long,
              attrs: { 'aria-pressed': String(s.langFilter === l.value), 'aria-label': L.namedControl(l.short, l.long) },
              dataset: { fid: `lang:${l.value}` },
              on: { click: () => this.actions.lang(l.value) },
            }),
          ),
        ),
        h(
          'button',
          {
            class: 'chip guide__chip guide__calm',
            type: 'button',
            title: t('guide.calmHint'),
            attrs: { 'aria-pressed': String(s.calmOnly) },
            dataset: { fid: 'calm' },
            on: { click: () => this.actions.calm() },
          },
          icon('leaf'),
          t('guide.calm'),
        ),
      ),
    );
  }

  /** Tabs pattern: arrows/Home/End move and select (automatic activation). */
  private onTabsKey(e: KeyboardEvent): void {
    const s = this.state;
    if (!s || !(e.target instanceof HTMLElement) || e.target.getAttribute('role') !== 'tab') return;
    const count = s.days.length;
    let next: number;
    switch (e.key) {
      case 'ArrowRight':
        next = (s.day + 1) % count;
        break;
      case 'ArrowLeft':
        next = (s.day - 1 + count) % count;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.actions.day(next);
    focusFid(this.days, `day:${next}`);
  }
}
