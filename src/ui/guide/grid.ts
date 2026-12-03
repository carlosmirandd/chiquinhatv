/**
 * Grid view of the guide: channels × time, like a TV EPG.
 *
 * - One scroll container for both axes: the time ruler is sticky on top, the channel column sticky on the left.
 * - Program cells are absolutely positioned by start/end. Only the visible window ± 3 h is in the DOM; the
 *   cells are re-rendered when the viewer scrolls close to its edge, when the day changes, or when an airing
 *   starts/ends (≤ 24 channels × a few dozen cells, so a re-render is cheap).
 * - Every tick moves the "now" line and the progress of on-air cells with CSS variables, without re-rendering.
 * - WAI-ARIA grid pattern: rows, rowheaders, gridcells and a roving tabindex. Arrows move like a TV guide
 *   (up/down keep the time cursor), Home/End, PageUp/PageDown change the day, Enter opens the details,
 *   T tunes, F favorites, N jumps to now.
 */
import type { AppContext } from '../../app/context';
import { airingTimeline, airingsInRange, resolveSlot, type Programs } from '../../core/schedule';
import { t } from '../../i18n';
import type { Airing, Channel, Episode } from '../../types';
import { h, prefersReducedMotion, setAttr, setText } from '../dom';
import { icon } from '../icons';
import * as L from './labels';
import * as M from './model';
import { IDS, revealOnPage, thumbImage } from './util';

export interface GridActions {
  tune(channelId: string): void;
  openDetail(channelId: string, at: number): void;
  toggleFavorite(channelId: string): void;
  /** PageUp/PageDown: switch to the previous/next day. */
  changeDay(delta: -1 | 1): void;
  /** 'N': back to today, at the current time, on this channel's row. */
  goToNow(channelId: string): void;
}

export interface GridInput {
  channels: Channel[];
  day: M.DayRange;
  hourPx: number;
  now: number;
  tunedId: string | null;
  favorites: ReadonlySet<string>;
  reminders: ReadonlySet<string>;
}

/** Where to scroll after an update: instant `t` at `ratio` of the visible track (0 = left edge). */
export interface ScrollRequest {
  t: number;
  ratio?: number;
  smooth?: boolean;
}

interface Row {
  channel: Channel;
  /** Every airing of the day (the cells are a window over them). */
  airings: Airing[];
  el: HTMLElement;
  head: HTMLElement;
  track: HTMLElement;
  /** Rendered cells by airing start. */
  cells: Map<number, HTMLElement>;
}

/** Wait for a possible second click before opening the details of an on-air cell. */
const DOUBLE_CLICK_MS = 240;
/** Widths used until the now pill and a ruler label can be measured (px; "07:36" pill, "07:30" label). */
const PILL_W_FALLBACK = 52;
const LABEL_W_FALLBACK = 44;

interface LiveCell {
  el: HTMLElement;
  airing: Airing;
}

export class GridView {
  readonly el: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly canvas: HTMLElement;
  private readonly head: HTMLElement;
  private readonly corner: HTMLElement;
  private readonly ruler: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly nowLine: HTMLElement;
  private readonly nowPill: HTMLElement;

  private input: GridInput | null = null;
  private rows: Row[] = [];
  private rendered: M.TimeWindow | null = null;
  private live: LiveCell[] = [];
  /** Next instant at which an airing (or the episode shown in a thumbnail) changes: re-render then. */
  private boundary = Infinity;
  /** Owner of the tab stop: a cell (start) or a row header (start = null). */
  private focus: { channelId: string; start: number | null } | null = null;
  /** Time cursor kept while moving up/down (EPG behaviour). */
  private anchor: number | null = null;
  /** Time at the left edge of the track; survives detaching the view (scroll offsets do not). */
  private viewTime: number | null = null;
  private moving = false;
  private frame = 0;
  /** A single click on an on-air cell waits a moment in case it is a double click (tune). */
  private clickTimer = 0;
  private pillMinute = -1;
  /** Ruler ticks (element + x) and the ones whose label the now pill currently hides. */
  private ticks: { el: HTMLElement; x: number }[] = [];
  private covered: HTMLElement[] = [];
  /** Measured widths of the now pill and of a ruler label (null = measure again). */
  private pillW: number | null = null;
  private labelW: number | null = null;

  constructor(
    private readonly ctx: AppContext,
    private readonly actions: GridActions,
  ) {
    this.corner = h('div', { class: 'guide-grid__corner' });
    this.nowPill = h('div', { class: 'guide-grid__pill', hidden: true });
    this.ruler = h('div', { class: 'guide-grid__ruler' });
    this.head = h('div', { class: 'guide-grid__head', attrs: { 'aria-hidden': 'true' } }, this.corner, this.ruler);
    this.rowsEl = h('div', { class: 'guide-grid__rows', attrs: { role: 'rowgroup' } });
    this.nowLine = h('div', { class: 'guide-grid__now', attrs: { 'aria-hidden': 'true' }, hidden: true });
    this.canvas = h(
      'div',
      { class: 'guide-grid__canvas', attrs: { role: 'grid', 'aria-describedby': IDS.gridHelp } },
      this.head,
      this.rowsEl,
      this.nowLine,
    );
    this.scroller = h('div', { class: 'guide-grid__scroller' }, this.canvas);
    this.el = h('div', { class: 'guide-grid' }, this.scroller);

    this.scroller.addEventListener('scroll', () => this.onScroll(), { passive: true });
    // A wider window shows more of the track than the cells rendered so far (± 3 h): render the newly visible part.
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.onResize()).observe(this.scroller);
    this.canvas.addEventListener('click', (e) => this.onClick(e));
    this.canvas.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.canvas.addEventListener('keydown', (e) => this.onKey(e));
    this.canvas.addEventListener('focusin', (e) => this.onFocusIn(e));
  }

  // ------------------------------------------------------------------------------------------------ public API

  /** Full render (rows + cells). Keeps the time of day on screen unless `scroll` says otherwise. */
  update(input: GridInput, scroll?: ScrollRequest): void {
    const prev = this.input;
    const day = M.toWindow(input.day);
    const dayChanged = !prev || prev.day.start !== input.day.start;

    let target: ScrollRequest | undefined = scroll;
    if (!target && this.viewTime !== null && prev) {
      const t = dayChanged ? M.sameTimeOnDay(this.viewTime, M.toWindow(prev.day), day) : this.viewTime;
      target = { t, ratio: 0 };
    }
    if (!target) target = { t: M.clamp(input.now, day.from, day.to - 1), ratio: 0.25 };

    // On another day the focus follows the time cursor to the cell at the same time of day.
    if (prev && dayChanged) {
      this.anchor = this.anchor !== null ? M.sameTimeOnDay(this.anchor, M.toWindow(prev.day), day) : null;
    }

    const hadFocus = this.canvas.contains(document.activeElement);
    // Browsers skip focus events while the window is in the background: read the focused cell itself.
    if (hadFocus) this.focus = this.focusOf(document.activeElement) ?? this.focus;
    this.input = { ...input };
    this.canvas.style.setProperty('--guide-track-w', `${M.trackWidth(day, input.hourPx)}px`);
    this.canvas.style.setProperty('--guide-hour-px', `${input.hourPx}px`);
    setAttr(this.canvas, 'aria-label', t('guide.gridLabel', L.dayLong(input.day)));
    setAttr(this.canvas, 'aria-rowcount', String(input.channels.length));
    setText(this.corner, L.dayShort(input.day));
    this.pillMinute = -1;
    this.renderRuler();
    this.renderRows();

    if (this.focus && dayChanged) {
      const row = this.rowOf(this.focus.channelId);
      if (row && this.focus.start !== null) {
        this.focus.start = M.airingNear(row.airings, this.anchor ?? target.t)?.start ?? null;
      }
    }

    const left = M.scrollLeftFor(target.t, day, input.hourPx, this.viewportWidth(), target.ratio ?? 0.25);
    this.rendered = null;
    if (target.smooth && !prefersReducedMotion()) {
      this.renderCells();
      this.scroller.scrollTo({ left, behavior: 'smooth' });
    } else {
      this.scroller.scrollLeft = left;
      this.rememberViewTime();
      this.renderCells();
    }
    this.updateNow(input.now);
    if (hadFocus) this.restoreFocus();
  }

  /** Called every second: moves the now line and the progress fills; re-renders cells at boundaries. */
  tick(now: number): void {
    const input = this.input;
    if (!input) return;
    input.now = now;
    if (now >= this.boundary) this.renderCells();
    else for (const c of this.live) c.el.style.setProperty('--progress', M.progressOf(c.airing, now).toFixed(4));
    this.updateNow(now);
  }

  /** Bring an instant into view (the time navigation and the "Agora" button). */
  scrollToTime(t: number, ratio = 0.25, smooth = false): void {
    const input = this.input;
    if (!input) return;
    const left = M.scrollLeftFor(t, M.toWindow(input.day), input.hourPx, this.viewportWidth(), ratio);
    this.setScrollLeft(left, smooth);
  }

  /** ← → by 2 h. Returns false at the edge of the day (the guide may then switch days). */
  shift(dir: -1 | 1): boolean {
    const input = this.input;
    if (!input) return false;
    const max = Math.max(0, this.scroller.scrollWidth - this.scroller.clientWidth);
    const current = this.scroller.scrollLeft;
    if ((dir < 0 && current <= 1) || (dir > 0 && current >= max - 1)) return false;
    const delta = (M.TIME_STEP / M.HOUR) * input.hourPx * dir;
    this.setScrollLeft(M.clamp(current + delta, 0, max), true);
    return true;
  }

  /** Time at the center of the visible track (kept when zooming). */
  centerTime(): number | null {
    const input = this.input;
    if (!input) return null;
    const w = M.visibleWindow(this.scroller.scrollLeft, this.viewportWidth(), M.toWindow(input.day), input.hourPx);
    return (w.from + w.to) / 2;
  }

  /** Scroll to now and to the row of `channelId` (default: the tuned one); optionally focus its on-air cell. */
  focusNow(channelId: string | null, opts: { focus?: boolean; smooth?: boolean } = {}): void {
    const input = this.input;
    if (!input) return;
    const row = (channelId ? this.rowOf(channelId) : undefined) ?? this.rowOf(input.tunedId ?? '') ?? this.rows[0];
    if (!row) return;
    const target = M.airingNear(row.airings, input.now);
    this.anchor = M.clamp(input.now, input.day.start, input.day.end - 1);
    this.focus = { channelId: row.channel.id, start: target?.start ?? null };
    this.scrollToTime(input.now, 0.25, !!opts.smooth);
    this.renderIfNeeded();
    this.scrollRowIntoView(row, true);
    this.syncTabStop();
    if (opts.focus) this.focusCurrent();
  }

  /** Cheap update when the tuned channel changes (no re-render). */
  setTuned(channelId: string | null): void {
    if (this.input) this.input.tunedId = channelId;
    for (const row of this.rows) {
      const tuned = row.channel.id === channelId;
      row.el.classList.toggle('is-tuned', tuned);
      setAttr(row.head, 'aria-label', t('guide.rowLabel', row.channel.number, L.channelName(row.channel), tuned));
    }
  }

  /** Give the focus back to the cell that owns the tab stop (e.g. after a sheet closes). */
  restoreFocus(): void {
    this.syncTabStop();
    this.focusCurrent();
  }

  // ------------------------------------------------------------------------------------------------ rendering

  private renderRuler(): void {
    const input = this.input!;
    this.ticks = M.rulerTicks(M.toWindow(input.day), input.hourPx).map((tk) => ({
      x: tk.x,
      el: h('span', { class: ['guide-grid__tick', tk.major && 'is-major'], style: { left: `${tk.x}px` }, text: L.clock(tk.t) }),
    }));
    this.covered = [];
    this.labelW = null;
    this.ruler.replaceChildren(...this.ticks.map((tk) => tk.el), this.nowPill);
  }

  private renderRows(): void {
    const input = this.input!;
    const programs = this.ctx.grade.programs();
    const day = M.toWindow(input.day);
    this.rows = input.channels.map((channel, index) => {
      const name = L.channelName(channel);
      const tuned = channel.id === input.tunedId;
      const fav = input.favorites.has(channel.id);
      const category = this.ctx.grade.category(channel.category);
      const head = h(
        'div',
        {
          class: 'guide-row__head',
          attrs: {
            role: 'rowheader',
            tabindex: '-1',
            'aria-label': t('guide.rowLabel', channel.number, name, tuned),
            'aria-describedby': IDS.rowHint,
          },
          dataset: { channel: channel.id },
          style: { '--cat-color': M.safeColor(category?.color) ?? undefined },
        },
        h('span', { class: 'guide-row__dot', attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'guide-row__num', text: String(channel.number) }),
        h('span', { class: 'guide-row__name', text: name }),
        h('span', { class: 'guide-row__tuned', attrs: { 'aria-hidden': 'true' }, title: t('guide.tuned') }, icon('tv')),
        h(
          'button',
          {
            class: ['guide-row__fav', 'icon-btn', 'icon-btn--sm', fav && 'is-on'],
            type: 'button',
            tabIndex: -1,
            attrs: { 'aria-pressed': String(fav), 'aria-label': t('guide.favToggle', name) },
            dataset: { action: 'fav' },
            // Mouse-only shortcut (keyboard: F on the row); must not steal the grid focus.
            on: { mousedown: (e: Event) => e.preventDefault() },
          },
          icon(fav ? 'starFilled' : 'star'),
        ),
      );
      const track = h('div', { class: 'guide-row__track', attrs: { role: 'none' } });
      const el = h(
        'div',
        { class: ['guide-row', tuned && 'is-tuned'], attrs: { role: 'row', 'aria-rowindex': String(index + 1) }, dataset: { channel: channel.id } },
        head,
        track,
      );
      return { channel, airings: airingsInRange(channel, programs, day.from, day.to), el, head, track, cells: new Map() };
    });
    this.rowsEl.replaceChildren(...this.rows.map((r) => r.el));
  }

  /** (Re)builds the cells of every row for the visible window ± buffer. */
  private renderCells(): void {
    const input = this.input;
    if (!input) return;
    const day = M.toWindow(input.day);
    const visible = M.visibleWindow(this.scroller.scrollLeft, this.viewportWidth(), day, input.hourPx);
    const win = M.renderWindow(visible, day);
    this.rendered = win;

    const hadFocus = this.rowsEl.contains(document.activeElement);
    const programs = this.ctx.grade.programs();
    const failed = this.ctx.failed.asSet();
    let boundary = M.nextBoundary(
      this.rows.map((r) => r.airings),
      input.now,
    );
    this.live = [];

    for (const row of this.rows) {
      const layouts = M.layoutCells(row.airings, day, input.hourPx, win);
      // The focused cell stays in the DOM even when scrolled away (so focus is never lost).
      const focusStart = this.focus?.channelId === row.channel.id ? this.focus.start : null;
      if (focusStart !== null && !layouts.some((l) => l.airing.start === focusStart)) {
        const focused = row.airings.find((a) => a.start === focusStart);
        if (focused) layouts.push(...M.layoutCells([focused], day, input.hourPx));
      }
      row.cells.clear();
      const els = layouts.map((l) => {
        const { el, episodeEnd } = this.cell(row, l, programs, failed);
        row.cells.set(l.airing.start, el);
        if (episodeEnd !== undefined && episodeEnd > input.now && episodeEnd < boundary) boundary = episodeEnd;
        return el;
      });
      row.track.replaceChildren(...els);
    }
    this.boundary = boundary;
    this.syncTabStop();
    if (hadFocus) this.focusCurrent();
  }

  private renderIfNeeded(): void {
    const input = this.input;
    if (!input) return;
    const day = M.toWindow(input.day);
    const visible = M.visibleWindow(this.scroller.scrollLeft, this.viewportWidth(), day, input.hourPx);
    if (M.needsRerender(this.rendered, visible, day)) this.renderCells();
  }

  private cell(row: Row, l: M.CellLayout, programs: Programs, failed: ReadonlySet<string>): { el: HTMLElement; episodeEnd?: number } {
    const input = this.input!;
    const { airing } = l;
    const now = input.now;
    const phase = M.phaseOf(airing, now);
    const density = M.cellDensity(l.width);
    const title = L.programTitle(airing);
    const range = L.timeRange(airing.start, airing.end);
    const reminder = input.reminders.has(l.key);
    const { color, tinted } = M.cellColor(airing.program, this.ctx.grade.category(row.channel.category));

    const el = h('div', {
      class: [
        'guide-cell',
        `is-${phase}`,
        `guide-cell--${density}`,
        tinted && 'is-tinted',
        l.cutStart && 'is-cut-start',
        l.cutEnd && 'is-cut-end',
        reminder && 'has-reminder',
      ],
      attrs: {
        role: 'gridcell',
        tabindex: '-1',
        'aria-label': L.cellLabel(row.channel, airing, now, { reminder, cutStart: l.cutStart, cutEnd: l.cutEnd }),
        'aria-current': phase === 'live' ? 'time' : null,
        // Tooltip only where the text does not fit.
        title: density === 'min' || density === 'xs' ? `${title} · ${range}` : null,
      },
      dataset: { channel: row.channel.id, start: airing.start },
      style: {
        left: `${l.left}px`,
        '--w': `${l.width}px`,
        '--cell-color': color ?? undefined,
        '--progress': phase === 'live' ? M.progressOf(airing, now).toFixed(4) : undefined,
      },
    });

    let episodeEnd: number | undefined;
    if (phase === 'live') {
      el.append(h('div', { class: 'guide-cell__fill', attrs: { 'aria-hidden': 'true' } }));
      this.live.push({ el, airing });
    }
    if (density !== 'min') {
      let thumb: HTMLImageElement | null = null;
      if (density === 'lg' && phase !== 'past') {
        const shown = this.episodeShown(row.channel, airing, phase, programs, failed);
        if (shown) {
          thumb = thumbImage(shown.episode, 'guide-cell__thumb', 64, 36);
          episodeEnd = shown.end;
        }
      }
      el.append(
        h(
          'div',
          { class: 'guide-cell__inner', attrs: { 'aria-hidden': 'true' } },
          thumb,
          h(
            'span',
            { class: 'guide-cell__text' },
            h('span', { class: 'guide-cell__title', text: title }),
            density === 'xs' ? null : h('span', { class: 'guide-cell__time', text: range }),
          ),
          reminder ? h('span', { class: 'guide-cell__bell' }, icon('bellFilled')) : null,
        ),
      );
    }
    return { el, episodeEnd };
  }

  /** Episode pictured on a cell: the one on air now, or the first one of an upcoming airing. */
  private episodeShown(
    channel: Channel,
    airing: Airing,
    phase: M.Phase,
    programs: Programs,
    failed: ReadonlySet<string>,
  ): { episode: Episode; end?: number } | null {
    if (phase === 'live') {
      const slot = resolveSlot(channel, programs, this.input!.now, failed);
      return slot && slot.airing.start === airing.start ? { episode: slot.episode, end: slot.episodeEnd } : null;
    }
    const first = airingTimeline(channel, programs, airing, 1)[0];
    return first ? { episode: first.episode } : null;
  }

  private updateNow(now: number): void {
    const input = this.input;
    if (!input) return;
    const x = M.nowX(now, M.toWindow(input.day), input.hourPx);
    this.nowLine.hidden = x === null;
    this.nowPill.hidden = x === null;
    if (x === null) {
      this.coverTicks([]);
      return;
    }
    const px = `${x.toFixed(1)}px`;
    this.nowLine.style.transform = `translateX(${px})`;
    this.nowPill.style.transform = `translateX(${px}) translateX(-50%)`;
    const minute = Math.floor(now / M.MINUTE);
    if (minute !== this.pillMinute) {
      this.pillMinute = minute;
      setText(this.nowPill, L.clock(now));
      // Measured again (once a minute at most): the text, the font or the TV mode may have changed its size.
      this.pillW = null;
      this.labelW = null;
    }
    // The pill hides the ruler label(s) it overlaps, so no half-covered "07:3" shows around it, at any zoom.
    this.pillW ??= this.nowPill.offsetWidth;
    // The widest label: an hour mark (bold) or a half hour.
    this.labelW ??= Math.max(0, ...this.ticks.slice(0, 2).map((tk) => tk.el.offsetWidth));
    const under = M.ticksUnderPill(this.ticks, x, this.pillW || PILL_W_FALLBACK, this.labelW || LABEL_W_FALLBACK);
    this.coverTicks(under.map((i) => this.ticks[i]!.el));
  }

  /** Hide the text of these ruler ticks (their tick line stays), show the others again. */
  private coverTicks(els: HTMLElement[]): void {
    for (const el of this.covered) if (!els.includes(el)) el.classList.remove('is-covered');
    for (const el of els) el.classList.add('is-covered');
    this.covered = els;
  }

  // ------------------------------------------------------------------------------------------------ geometry

  private channelWidth(): number {
    return this.corner.offsetWidth;
  }

  private viewportWidth(): number {
    return Math.max(0, this.scroller.clientWidth - this.channelWidth());
  }

  private setScrollLeft(left: number, smooth: boolean): void {
    if (smooth && !prefersReducedMotion()) {
      this.scroller.scrollTo({ left, behavior: 'smooth' });
    } else {
      this.scroller.scrollLeft = left;
      this.rememberViewTime();
      this.renderIfNeeded();
    }
  }

  private rememberViewTime(): void {
    const input = this.input;
    if (!input || !this.scroller.isConnected) return;
    this.viewTime = M.timeAtX(this.scroller.scrollLeft, input.day.start, input.hourPx);
  }

  private onResize(): void {
    if (!this.input || !this.scroller.isConnected || !this.scroller.clientWidth) return;
    this.renderIfNeeded();
  }

  private onScroll(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.rememberViewTime();
      this.renderIfNeeded();
    });
  }

  private rowOf(channelId: string): Row | undefined {
    return this.rows.find((r) => r.channel.id === channelId);
  }

  /** Vertical scroll inside the grid so the row is visible below the sticky ruler. */
  private scrollRowIntoView(row: Row, center = false): void {
    const headH = this.head.offsetHeight;
    const top = row.el.offsetTop;
    const height = row.el.offsetHeight;
    const view = this.scroller.clientHeight - headH;
    if (center) {
      this.scroller.scrollTop = Math.max(0, top - headH - (view - height) / 2);
      return;
    }
    if (top - headH < this.scroller.scrollTop) this.scroller.scrollTop = top - headH;
    else if (top + height > this.scroller.scrollTop + this.scroller.clientHeight) {
      this.scroller.scrollTop = top + height - this.scroller.clientHeight;
    }
  }

  /** Horizontal scroll so that a reasonable part of the airing is on screen. */
  private ensureVisible(airing: Airing): void {
    const input = this.input!;
    const day = M.toWindow(input.day);
    const visible = M.visibleWindow(this.scroller.scrollLeft, this.viewportWidth(), day, input.hourPx);
    const start = Math.max(airing.start, day.from);
    const end = Math.min(airing.end, day.to);
    const overlap = Math.min(end, visible.to) - Math.max(start, visible.from);
    const wanted = Math.min(end - start, (visible.to - visible.from) * 0.3);
    if (overlap < wanted) this.setScrollLeft(M.scrollLeftFor(start, day, input.hourPx, this.viewportWidth(), 0.04), false);
  }

  // ------------------------------------------------------------------------------------------------ focus

  private focusTarget(): HTMLElement | null {
    if (!this.focus) return null;
    const row = this.rowOf(this.focus.channelId);
    if (!row) return null;
    return this.focus.start === null ? row.head : (row.cells.get(this.focus.start) ?? null);
  }

  /** Default tab stop: the on-air cell of the tuned channel (or of the first row). */
  private defaultTarget(): HTMLElement | null {
    const input = this.input;
    if (!input) return null;
    const tuned = this.rowOf(input.tunedId ?? '');
    const ordered = tuned ? [tuned, ...this.rows.filter((r) => r !== tuned)] : this.rows;
    for (const row of ordered) {
      const live = row.airings.find((a) => M.phaseOf(a, input.now) === 'live');
      const el = live ? row.cells.get(live.start) : undefined;
      if (el) return el;
    }
    const first = this.rows[0];
    return first ? (first.cells.values().next().value ?? first.head) : null;
  }

  /** Exactly one element of the grid is in the tab order (roving tabindex). */
  private syncTabStop(): void {
    const target = this.focusTarget() ?? this.defaultTarget();
    for (const el of this.canvas.querySelectorAll<HTMLElement>('[tabindex="0"]')) if (el !== target) el.tabIndex = -1;
    if (target) target.tabIndex = 0;
  }

  private focusCurrent(): void {
    const el = this.focusTarget();
    if (!el) return;
    this.moving = true;
    el.focus({ preventScroll: true });
    this.moving = false;
  }

  /** Which cell (or row header) an element is. */
  private focusOf(target: Element | null): { channelId: string; start: number | null } | null {
    const el = target?.closest<HTMLElement>('.guide-cell, .guide-row__head');
    if (!el?.dataset.channel) return null;
    return { channelId: el.dataset.channel, start: el.classList.contains('guide-cell') ? Number(el.dataset.start) : null };
  }

  private onFocusIn(e: FocusEvent): void {
    const focus = this.focusOf(e.target as Element);
    if (!focus) return;
    const { start } = focus;
    this.focus = focus;
    if (!this.moving && start !== null && this.input) {
      // Focus by pointer/Tab: the time cursor goes to the visible part of that cell.
      const visible = M.visibleWindow(this.scroller.scrollLeft, this.viewportWidth(), M.toWindow(this.input.day), this.input.hourPx);
      this.anchor = Math.max(start, visible.from);
    }
    this.syncTabStop();
  }

  /** Move the focus to an airing of a row (or to the row header when `airing` is null). */
  private moveTo(row: Row, airing: Airing | null | undefined, keepAnchor = false): void {
    const input = this.input!;
    if (airing) {
      if (!keepAnchor) {
        const visible = M.visibleWindow(this.scroller.scrollLeft, this.viewportWidth(), M.toWindow(input.day), input.hourPx);
        this.anchor = M.clamp(Math.max(airing.start, Math.min(visible.from, airing.end - 1)), input.day.start, input.day.end - 1);
      }
      this.focus = { channelId: row.channel.id, start: airing.start };
      this.ensureVisible(airing);
      if (!row.cells.has(airing.start)) this.renderCells();
    } else {
      this.focus = { channelId: row.channel.id, start: null };
    }
    this.scrollRowIntoView(row);
    this.syncTabStop();
    this.focusCurrent();
    revealOnPage(this.focusTarget());
  }

  // ------------------------------------------------------------------------------------------------ events

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const fav = target.closest<HTMLElement>('[data-action="fav"]');
    const head = target.closest<HTMLElement>('.guide-row__head');
    if (fav && head?.dataset.channel) {
      e.stopPropagation();
      this.actions.toggleFavorite(head.dataset.channel);
      return;
    }
    if (head?.dataset.channel) {
      this.actions.tune(head.dataset.channel);
      return;
    }
    const cell = target.closest<HTMLElement>('.guide-cell');
    const channelId = cell?.dataset.channel;
    if (!cell || !channelId || e.detail > 1) return;
    const start = Number(cell.dataset.start);
    window.clearTimeout(this.clickTimer);
    if (cell.classList.contains('is-live') && e.detail === 1) {
      this.clickTimer = window.setTimeout(() => this.actions.openDetail(channelId, start), DOUBLE_CLICK_MS);
    } else {
      this.actions.openDetail(channelId, start);
    }
  }

  /** Double click on the program on air tunes it directly. */
  private onDoubleClick(e: MouseEvent): void {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('.guide-cell');
    if (!cell?.dataset.channel || !cell.classList.contains('is-live')) return;
    window.clearTimeout(this.clickTimer);
    this.actions.tune(cell.dataset.channel);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.altKey || e.metaKey || e.defaultPrevented) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('.guide-cell, .guide-row__head');
    const input = this.input;
    if (!el || !input) return;
    const rowIndex = this.rows.findIndex((r) => r.channel.id === el.dataset.channel);
    const row = this.rows[rowIndex];
    if (!row) return;
    const isHead = !el.classList.contains('guide-cell');
    const start = isHead ? null : Number(el.dataset.start);
    const airing = start === null ? undefined : row.airings.find((a) => a.start === start);
    const anchor = this.anchor ?? airing?.start ?? M.clamp(input.now, input.day.start, input.day.end - 1);

    let handled = true;
    switch (e.key) {
      case 'ArrowRight':
        if (isHead) this.moveTo(row, M.airingNear(row.airings, anchor));
        else if (start !== null) {
          const next = M.neighbourAiring(row.airings, start, 1);
          if (next) this.moveTo(row, next);
        }
        break;
      case 'ArrowLeft':
        if (!isHead && start !== null) this.moveTo(row, M.neighbourAiring(row.airings, start, -1) ?? null);
        break;
      case 'ArrowUp':
      case 'ArrowDown': {
        const other = this.rows[rowIndex + (e.key === 'ArrowUp' ? -1 : 1)];
        if (other) this.moveTo(other, isHead ? null : M.airingNear(other.airings, anchor), true);
        break;
      }
      case 'Home': {
        const r = e.ctrlKey ? this.rows[0] : row;
        if (r) this.moveTo(r, r.airings[0]);
        break;
      }
      case 'End': {
        const r = e.ctrlKey ? this.rows[this.rows.length - 1] : row;
        if (r) this.moveTo(r, r.airings[r.airings.length - 1]);
        break;
      }
      case 'PageUp':
      case 'PageDown':
        this.actions.changeDay(e.key === 'PageUp' ? -1 : 1);
        break;
      case 'Enter':
      case ' ':
        if (isHead) this.actions.tune(row.channel.id);
        else if (airing) this.actions.openDetail(row.channel.id, airing.start);
        break;
      default:
        handled = !e.ctrlKey && this.onLetter(e.key.toLowerCase(), row);
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private onLetter(key: string, row: Row): boolean {
    if (key === 't') this.actions.tune(row.channel.id);
    else if (key === 'f') this.actions.toggleFavorite(row.channel.id);
    else if (key === 'n') this.actions.goToNow(row.channel.id);
    else return false;
    return true;
  }
}
