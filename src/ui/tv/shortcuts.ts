/**
 * "Keyboard & remote shortcuts" sheet (bus `ui:open {sheet: 'shortcuts'}` or the `?` key).
 * Grouped tables (Watch, Channels, Guide, Remote control); in TV mode the remote group comes first.
 * When single-character shortcuts are turned off in the settings, a note says so above the tables.
 */
import './strings';
import { onLangChange, t } from '../../i18n';
import { h, replace } from '../dom';
import { icon, type IconName } from '../icons';
import { openSheet, type SheetHandle } from '../overlay';
import { singleCharacterShortcuts, type ColorKey } from './keys';

/** One key cap: what is printed on it, plus a spoken name when the glyph alone is not clear. */
interface KeyCap {
  label: string;
  spoken?: string;
  color?: ColorKey;
}

interface Row {
  /** Alternatives ("↑ ↓ or PgUp PgDn"); each alternative is a sequence of caps. */
  keys: KeyCap[][];
  action: string;
}

interface Group {
  id: 'watch' | 'channels' | 'guide' | 'remote';
  icon: IconName;
  rows: Row[];
  note?: string;
}

const cap = (label: string, spoken?: string): KeyCap => ({ label, spoken });
const colorCap = (color: ColorKey): KeyCap => ({ label: t(`tv.key.${color}`), color });

/** The groups, built with the current language. */
function groups(): Group[] {
  const up = cap('↑', t('tv.key.up'));
  const down = cap('↓', t('tv.key.down'));
  const left = cap('←', t('tv.key.left'));
  const right = cap('→', t('tv.key.right'));
  return [
    {
      id: 'watch',
      icon: 'tv',
      rows: [
        { keys: [[cap('M')]], action: t('tv.shortcuts.mute') },
        { keys: [[cap('C')]], action: t('tv.shortcuts.captions') },
        { keys: [[cap('F')]], action: t('tv.shortcuts.fullscreen') },
        { keys: [[cap('I')]], action: t('tv.shortcuts.info') },
        { keys: [[cap('Enter')]], action: t('tv.shortcuts.live') },
        { keys: [[cap('Esc')]], action: t('tv.shortcuts.close') },
      ],
    },
    {
      id: 'channels',
      icon: 'list',
      rows: [
        {
          keys: [
            [up, down],
            [cap('PgUp'), cap('PgDn')],
          ],
          action: t('tv.shortcuts.zap'),
        },
        { keys: [[cap('0–9')]], action: t('tv.shortcuts.number') },
        { keys: [[cap('⌫', t('tv.key.backspace'))]], action: t('tv.shortcuts.last') },
        { keys: [[cap('R')]], action: t('tv.shortcuts.random') },
      ],
    },
    {
      id: 'guide',
      icon: 'grid',
      rows: [
        { keys: [[cap('G')]], action: t('tv.shortcuts.guide') },
        { keys: [[left, right, up, down]], action: t('tv.shortcuts.navigate') },
        { keys: [[cap('Enter')]], action: t('tv.shortcuts.open') },
        { keys: [[cap('Esc')]], action: t('tv.shortcuts.backToTv') },
        { keys: [[cap('?')]], action: t('tv.shortcuts.help') },
      ],
    },
    {
      id: 'remote',
      icon: 'remote',
      rows: [
        { keys: [[cap('CH +'), cap('CH −')]], action: t('tv.shortcuts.chZap') },
        { keys: [[cap('0–9')]], action: t('tv.shortcuts.goTo') },
        { keys: [[cap('PRE-CH')]], action: t('tv.shortcuts.last') },
        { keys: [[cap('PAUSE')]], action: t('tv.shortcuts.pause') },
        { keys: [[cap('PLAY')]], action: t('tv.shortcuts.live') },
        { keys: [[cap('INFO')]], action: t('tv.shortcuts.info') },
        { keys: [[cap('GUIDE')]], action: t('tv.shortcuts.green') },
        { keys: [[colorCap('red')]], action: t('tv.shortcuts.red') },
        { keys: [[colorCap('green')]], action: t('tv.shortcuts.green') },
        { keys: [[colorCap('yellow')]], action: t('tv.shortcuts.yellow') },
        { keys: [[colorCap('blue')]], action: t('tv.shortcuts.blue') },
        { keys: [[cap(t('tv.key.back'))]], action: t('tv.shortcuts.backRemote') },
      ],
      note: t('tv.shortcuts.plainRemote'),
    },
  ];
}

function renderCap(k: KeyCap): HTMLElement {
  const kbd = h('kbd', { class: ['kbd', 'tv-kbd', k.color && `tv-kbd--color tv-kbd--${k.color}`] });
  if (k.color) kbd.append(h('span', { class: 'tv-kbd__dot', attrs: { 'aria-hidden': 'true' } }));
  if (k.spoken) {
    kbd.append(
      h('span', { text: k.label, attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'visually-hidden', text: k.spoken }),
    );
  } else {
    kbd.append(k.label);
  }
  return kbd;
}

function renderKeys(row: Row): HTMLElement {
  const cell = h('th', { class: 'tv-shortcuts__keys', attrs: { scope: 'row' } });
  row.keys.forEach((alternative, i) => {
    if (i > 0) cell.append(h('span', { class: 'tv-shortcuts__or', text: t('tv.shortcuts.or') }));
    cell.append(h('span', { class: 'tv-shortcuts__combo' }, alternative.map(renderCap)));
  });
  return cell;
}

function renderGroup(group: Group): HTMLElement {
  const titleId = `tv-shortcuts-${group.id}`;
  return h(
    'section',
    {
      class: ['tv-shortcuts__group', `tv-shortcuts__group--${group.id}`],
      attrs: { 'aria-labelledby': titleId },
    },
    h(
      'h3',
      { class: 'tv-shortcuts__title', id: titleId },
      icon(group.icon),
      t(`tv.shortcuts.group.${group.id}`),
    ),
    h(
      'table',
      { class: 'tv-shortcuts__table' },
      h(
        'thead',
        { class: 'visually-hidden' },
        h(
          'tr',
          null,
          h('th', { attrs: { scope: 'col' }, text: t('tv.shortcuts.colKey') }),
          h('th', { attrs: { scope: 'col' }, text: t('tv.shortcuts.colAction') }),
        ),
      ),
      h(
        'tbody',
        null,
        group.rows.map((row) =>
          h('tr', null, renderKeys(row), h('td', { class: 'tv-shortcuts__action', text: row.action })),
        ),
      ),
    ),
    group.note
      ? h('p', { class: 'tv-shortcuts__note' }, icon('info'), h('span', { text: group.note }))
      : null,
  );
}

function renderBody(root: HTMLElement, tvFirst: boolean): void {
  const list = groups();
  if (tvFirst)
    list.unshift(
      ...list.splice(
        list.findIndex((g) => g.id === 'remote'),
        1,
      ),
    );
  replace(
    root,
    h('p', { class: 'tv-shortcuts__intro', text: t('tv.shortcuts.intro') }),
    singleCharacterShortcuts()
      ? null
      : h(
          'p',
          { class: 'tv-shortcuts__note' },
          icon('info'),
          h('span', { text: t('tv.shortcuts.singleKeysOff') }),
        ),
    h('div', { class: 'tv-shortcuts__groups' }, list.map(renderGroup)),
    h('p', { class: 'tv-shortcuts__linear' }, icon('radio'), h('span', { text: t('tv.shortcuts.linear') })),
  );
}

let current: SheetHandle | null = null;

/** Open the shortcuts sheet (or keep the one already open). */
export function openShortcutsSheet(opts: { tvMode: boolean }): SheetHandle {
  if (current) return current;
  const body = h('div', { class: 'tv-shortcuts' });
  renderBody(body, opts.tvMode);
  // Language switched while the sheet is open: re-render in place.
  const stopLang = onLangChange(() => {
    renderBody(body, opts.tvMode);
    const title = current?.root.querySelector('.sheet__title');
    if (title) title.textContent = t('tv.shortcuts.title');
  });
  current = openSheet({
    title: t('tv.shortcuts.title'),
    body,
    wide: true,
    className: 'tv-sheet tv-sheet--shortcuts',
    onClose: () => {
      stopLang();
      current = null;
    },
  });
  return current;
}
