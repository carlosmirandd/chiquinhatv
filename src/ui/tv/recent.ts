/**
 * "Recent channels" sheet (bus `ui:open {sheet: 'recent'}` or the yellow key): the last channels watched
 * (`store.recent`, most recent first) with what is on now; a click tunes. Plus a "Last channel" button.
 */
import './strings';
import type { AppContext } from '../../app/context';
import { airingAt } from '../../core/schedule';
import { formatClock } from '../../core/time';
import { locale, onLangChange, t, tx } from '../../i18n';
import type { Airing, Channel } from '../../types';
import { h, replace, setText } from '../dom';
import { icon } from '../icons';
import { openSheet, type SheetHandle } from '../overlay';

export interface RecentEntry {
  channel: Channel;
  /** The channel tuned right now. */
  current: boolean;
}

/**
 * The recent list to show: known channels only (user channels may have been deleted), allowed in the current
 * mode (kids mode hides the others), without duplicates, most recent first.
 */
export function recentChannels(
  ids: readonly string[],
  lookup: (id: string) => Channel | undefined,
  canTune: (channel: Channel) => boolean,
  currentId: string | null,
): RecentEntry[] {
  const seen = new Set<string>();
  const out: RecentEntry[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const channel = lookup(id);
    if (!channel || !canTune(channel)) continue;
    out.push({ channel, current: channel.id === currentId });
  }
  return out;
}

/** "Program · until 14:30" for a channel right now. */
function nowLine(ctx: AppContext, channel: Channel): string {
  let current: Airing | null = null;
  try {
    current = airingAt(channel, ctx.grade.programs(), ctx.now()).current;
  } catch {
    // A malformed user channel must not break the list.
  }
  if (!current) return t('tv.recent.offAir');
  return `${t('common.now')}: ${tx(current.program.title)} · ${t('tv.recent.until', formatClock(current.end, locale()))}`;
}

function channelLabel(channel: Channel): string {
  return `${channel.number} · ${tx(channel.name)}`;
}

let open: SheetHandle | null = null;

export function openRecentSheet(ctx: AppContext): SheetHandle {
  if (open) return open;
  const { store, grade, bus } = ctx;

  const body = h('div', { class: 'tv-recent' });
  const lastBtn = h('button', { class: 'btn btn--primary tv-recent__last', attrs: { type: 'button' } });
  /** Lines updated in place while the sheet is open (what's on changes over time). */
  let lines: { channel: Channel; el: HTMLElement }[] = [];

  const tuneAndClose = (channelId: string) => {
    const same = store.get().channelId === channelId;
    handle.close();
    if (same) bus.emit('osd:info', { reason: 'info' });
    else ctx.tune(channelId);
  };

  const renderLast = () => {
    const prevId = store.get().previousChannelId;
    const prev = prevId ? grade.channel(prevId) : undefined;
    const ok = !!prev && ctx.canTune(prev);
    replace(
      lastBtn,
      icon('chevronLeft'),
      h('span', { text: ok ? t('tv.recent.lastTo', channelLabel(prev)) : t('tv.recent.last') }),
    );
    lastBtn.disabled = !ok;
  };

  const render = () => {
    const s = store.get();
    const entries = recentChannels(
      s.recent,
      (id) => grade.channel(id),
      (c) => ctx.canTune(c),
      s.channelId,
    );
    lines = [];
    if (!entries.length) {
      replace(
        body,
        h('div', { class: 'tv-recent__empty' }, icon('clock'), h('p', { text: t('tv.recent.empty') })),
      );
    } else {
      replace(
        body,
        h('p', { class: 'tv-recent__intro', text: t('tv.recent.intro') }),
        h(
          'ul',
          { class: 'tv-recent__list', attrs: { role: 'list' } },
          entries.map(({ channel, current }) => {
            const now = h('span', { class: 'tv-recent__now', text: nowLine(ctx, channel) });
            lines.push({ channel, el: now });
            const emoji = grade.category(channel.category)?.emoji;
            return h(
              'li',
              null,
              h(
                'button',
                {
                  class: 'tv-recent__item',
                  attrs: { type: 'button', 'aria-current': current ? 'true' : null },
                  on: { click: () => tuneAndClose(channel.id) },
                },
                h('span', { class: 'tv-recent__number', text: String(channel.number) }),
                h(
                  'span',
                  { class: 'tv-recent__text' },
                  h(
                    'span',
                    { class: 'tv-recent__name' },
                    emoji
                      ? h('span', {
                          class: 'tv-recent__emoji',
                          text: emoji,
                          attrs: { 'aria-hidden': 'true' },
                        })
                      : null,
                    h('span', { class: 'truncate', text: tx(channel.name) }),
                  ),
                  now,
                ),
                current
                  ? h('span', { class: 'badge badge--mint tv-recent__badge', text: t('tv.recent.watching') })
                  : h(
                      'span',
                      { class: 'tv-recent__go', attrs: { 'aria-hidden': 'true' } },
                      icon('chevronRight'),
                    ),
              ),
            );
          }),
        ),
      );
    }
    renderLast();
  };

  lastBtn.addEventListener('click', () => {
    const prevId = store.get().previousChannelId;
    if (prevId) tuneAndClose(prevId);
  });

  render();

  // Keep "what's on" fresh (cheap: a few channels, every 15 s) and follow language/grade changes.
  let lastRefresh = 0;
  const stopTick = bus.on('tick', ({ now }) => {
    if (now - lastRefresh < 15_000) return;
    lastRefresh = now;
    for (const line of lines) setText(line.el, nowLine(ctx, line.channel));
  });
  const stopGrade = bus.on('grade:changed', render);
  const stopLang = onLangChange(() => {
    render();
    const title = handle.root.querySelector('.sheet__title');
    if (title) title.textContent = t('tv.recent.title');
  });

  const handle = openSheet({
    title: t('tv.recent.title'),
    body,
    footer: lastBtn,
    className: 'tv-sheet tv-sheet--recent',
    // Start on the most recent *other* channel: that is usually where the viewer wants to go back to.
    initialFocus:
      body.querySelector<HTMLElement>('.tv-recent__item:not([aria-current])') ??
      body.querySelector<HTMLElement>('.tv-recent__item') ??
      undefined,
    onClose: () => {
      stopTick();
      stopGrade();
      stopLang();
      open = null;
    },
  });
  open = handle;
  return handle;
}
