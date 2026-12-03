/**
 * "Imprimir programação do dia": a printable agenda of one channel for one day.
 *
 *   printAgenda({ channelId: 'chiquinha-kids', dayOffset: 1 })       // tomorrow, as a table
 *   printAgenda({ channelId: 'chiquinha-kids', kids: true })         // today, as a visual schedule for kids
 *
 * It appends a #print-root section to <body>, adds html.is-printing and calls window.print(). On screen #print-root
 * is never displayed (print.css), so nothing is ever drawn over the YouTube player; @media print shows only it.
 * Everything is removed on 'afterprint' (or after a fallback timeout, for browsers that never send it).
 *
 * The normal variant lists every airing of the day (time range, title, short description, creator). The kids variant
 * is a calm, TEA-friendly visual schedule: one big card per program block between waking up and bedtime, with a
 * hollow square to tick by hand. Both write their times on the channel's own clock and say so. The kids sheet is for
 * the viewer's today (its wake-up and bedtime are the viewer's wall clock), the normal one for the channel's date.
 */
import './print.css';
import './strings';

import { appRoot } from '../../app/paths';
import { localTimeZone, zonedToEpoch } from '../../core/time';
import { getLang, locale, t } from '../../i18n';
import { h } from '../dom';
import * as L from '../guide/labels';
import { toast } from '../overlay';
import { agendaSpan, buildAgenda, displayUrl, wallClock, type Agenda, type AgendaDate } from './agendaLogic';
import { printContext } from './host';

const ROOT_ID = 'print-root';
const PRINTING_CLASS = 'is-printing';
/** Safety net for browsers that never fire 'afterprint' (the root is invisible on screen meanwhile). */
const FALLBACK_CLEANUP_MS = 60_000;

/** Removes the current print root (one print at a time). */
let cleanup: (() => void) | null = null;

export function printAgenda(opts: { channelId: string; dayOffset?: number; kids?: boolean }): void {
  const ctx = printContext();
  if (!ctx?.grade.loaded) {
    toast(t('print.unavailable'), { icon: 'info' });
    return;
  }
  const channel = ctx.grade.channel(opts.channelId);
  if (!channel) {
    toast(t('print.notFound'), { icon: 'alert' });
    return;
  }
  cleanup?.();

  const now = ctx.now();
  const dayOffset = Number.isFinite(opts.dayOffset) ? Math.trunc(opts.dayOffset as number) : 0;
  const kids = opts.kids === true;
  // Kids: the bedtime settings are the viewer's wall clock (like the kids bedtime itself), and so is the sheet's date.
  const { date, window: span } = agendaSpan(now, dayOffset, channel.timezone, kids ? { bedtime: ctx.store.get().bedtime, timeZone: localTimeZone() } : null);
  const agenda = buildAgenda({ channel, programs: ctx.grade.programs(), now, dayOffset, lang: getLang(), window: span });

  const noon = zonedToEpoch(date.year, date.month, date.day, 12 * 60, agenda.timeZone);
  const zoneNote = t('print.zone', `${L.zoneName(agenda.timeZone, noon)} (${L.zoneOffset(agenda.timeZone, noon)})`);
  const channelLine = t('print.channel', agenda.number, agenda.name);
  const root = span
    ? kidsSheet(agenda, { channelLine, zoneNote, date: longDate(date, false), bedtime: wallClock(span.to, agenda.timeZone) })
    : normalSheet(agenda, { channelLine, zoneNote, date: longDate(date, true) });

  // The document title names the PDF ("Salvar como PDF") and the browser's print header.
  const previousTitle = document.title;
  const printTitle = t('print.docTitle', channelLine, longDate(date, true));
  const html = document.documentElement;
  let timer = 0;
  const done = (): void => {
    if (cleanup !== done) return;
    cleanup = null;
    window.removeEventListener('afterprint', done);
    window.clearTimeout(timer);
    root.remove();
    html.classList.remove(PRINTING_CLASS);
    if (document.title === printTitle) document.title = previousTitle;
  };
  cleanup = done;

  document.body.append(root);
  html.classList.add(PRINTING_CLASS);
  document.title = printTitle;
  window.addEventListener('afterprint', done);
  timer = window.setTimeout(done, FALLBACK_CLEANUP_MS);
  try {
    window.print();
  } catch {
    done();
    toast(t('print.failed'), { icon: 'alert' });
  }
}

/** "Quinta-feira, 3 de dezembro de 2026" (a calendar date: formatted at UTC noon, never shifted). */
function longDate(d: AgendaDate, withYear: boolean): string {
  const text = new Intl.DateTimeFormat(locale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(d.year, d.month - 1, d.day, 12)));
  return text.charAt(0).toLocaleUpperCase(locale()) + text.slice(1);
}

interface SheetText {
  channelLine: string;
  zoneNote: string;
  date: string;
}

function footer(...extra: (HTMLElement | null)[]): HTMLElement {
  return h(
    'footer',
    { class: 'print-agenda__foot' },
    ...extra,
    h('p', { class: 'print-agenda__url', text: displayUrl(appRoot()) }),
    h('p', { class: 'print-agenda__yt', text: t('print.attribution') }),
  );
}

/** Table of the whole day. */
function normalSheet(agenda: Agenda, text: SheetText): HTMLElement {
  const list = agenda.rows.length
    ? h(
        'table',
        { class: 'print-agenda__table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { class: 'print-agenda__time', attrs: { scope: 'col' }, text: t('print.time') }),
            h('th', { attrs: { scope: 'col' }, text: t('print.program') }),
            h('th', { class: 'print-agenda__creator', attrs: { scope: 'col' }, text: t('print.creator') }),
          ),
        ),
        h(
          'tbody',
          null,
          ...agenda.rows.map((r) =>
            h(
              'tr',
              null,
              h('td', { class: 'print-agenda__time', text: r.allDay ? t('print.allDay') : t('print.range', r.startLabel, r.endLabel) }),
              h(
                'td',
                null,
                h('strong', { class: 'print-agenda__title', text: r.title }),
                r.description ? h('span', { class: 'print-agenda__desc', text: r.description }) : null,
              ),
              h('td', { class: 'print-agenda__creator', text: r.creator || '—' }),
            ),
          ),
        ),
      )
    : h('p', { class: 'print-agenda__empty', text: t('print.empty') });

  return h(
    'section',
    { id: ROOT_ID, class: 'print-agenda', attrs: { lang: locale(), 'aria-label': text.channelLine } },
    h(
      'header',
      { class: 'print-agenda__head' },
      h(
        'div',
        { class: 'print-agenda__id' },
        h('p', { class: 'print-agenda__brand', text: t('app.name') }),
        h('h1', { class: 'print-agenda__channel', text: text.channelLine }),
      ),
      h(
        'div',
        { class: 'print-agenda__when' },
        h('p', { class: 'print-agenda__date', text: text.date }),
        h('p', { class: 'print-agenda__zone', text: text.zoneNote }),
      ),
    ),
    list,
    footer(),
  );
}

/** Visual schedule for kids: one big card per block, a hollow square to tick, bedtime last. No images, no rewards. */
function kidsSheet(agenda: Agenda, text: SheetText & { bedtime: string }): HTMLElement {
  const card = (time: string, title: string, until: string | null, bed = false) =>
    h(
      'li',
      { class: ['print-kids__card', bed && 'print-kids__card--bed'] },
      h('span', { class: 'print-kids__box', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'print-kids__time', text: time }),
      h(
        'span',
        { class: 'print-kids__text' },
        h('span', { class: 'print-kids__name', text: title }),
        until ? h('span', { class: 'print-kids__until', text: until }) : null,
      ),
    );

  return h(
    'section',
    { id: ROOT_ID, class: ['print-agenda', 'print-agenda--kids'], attrs: { lang: locale(), 'aria-label': t('print.kids.title') } },
    h(
      'header',
      { class: 'print-kids__head' },
      h('p', { class: 'print-agenda__brand', text: t('app.name') }),
      h('h1', { class: 'print-kids__title', text: t('print.kids.title') }),
      h('p', { class: 'print-kids__date', text: text.date }),
      h('p', { class: 'print-kids__channel', text: text.channelLine }),
      h('p', { class: 'print-kids__hint', text: t('print.kids.hint') }),
    ),
    agenda.rows.length ? null : h('p', { class: 'print-agenda__empty', text: t('print.kids.empty') }),
    h(
      'ol',
      { class: 'print-kids__list' },
      ...agenda.rows.map((r) => card(r.startLabel, r.title, t('print.kids.until', r.endLabel))),
      card(text.bedtime, t('print.kids.bedtime'), null, true),
    ),
    footer(h('p', { class: 'print-agenda__zone', text: text.zoneNote })),
  );
}
