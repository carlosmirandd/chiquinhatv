/**
 * Confirmation sheet for a channel received by link (`#c=…`): what it is, its first videos, a reminder that the
 * videos were picked by whoever sent the link, then "Adicionar canal" (or, when the viewer already has that channel,
 * "Assistir o meu" / "Trocar pelo do link").
 *
 * The link carries only ids. While the sheet is open the videos are checked in the background (Worker: titles,
 * durations and availability; without it: oEmbed titles for the preview), so adding is instant most of the time.
 */
import type { SharedChannel } from '../../data/share';
import { LIMITS, type UserChannel } from '../../data/userChannels';
import { thumbnailUrl } from '../../data/youtubeUrls';
import { onLangChange, t } from '../../i18n';
import { h, replace } from '../dom';
import { icon } from '../icons';
import { openSheet, toast } from '../overlay';
import type { ChannelLibrary } from './library';
import { hasWorker, isAbort } from './resolver';
import { channelAvatar, uid } from './util';

/** How many videos the sheet previews. */
const PREVIEW = 4;

export interface ImportLinkOptions {
  lib: ChannelLibrary;
  shared: SharedChannel;
  /** The channel was stored: tune it and tell the viewer (called before the sheet closes). */
  onAdded(channel: UserChannel, replaced: boolean, skipped: number): void;
  /** The viewer chose to watch the copy they already had. */
  onWatchExisting(channel: UserChannel): void;
  /** Called once when the sheet goes away, whatever the outcome. */
  onClose(): void;
}

export interface ImportLinkHandle {
  close(): void;
}

type Prepared = { channel: UserChannel; skipped: number };

export function openImportLink(o: ImportLinkOptions): ImportLinkHandle {
  const { lib, shared } = o;
  const existing = shared.id ? lib.get(shared.id) : undefined;
  const abort = new AbortController();
  const titleId = uid('import-q');
  let prepared: Prepared | null = null;
  let busy = false;
  let frame = 0;

  const body = h('div', { class: 'builder-import' });
  const footer = h('div', { class: 'builder-import__footer' });

  // Check the videos right away (Worker), or fetch the preview titles (oEmbed).
  const preparing: Promise<Prepared> = lib.prepareShared(shared, existing ? { id: existing.id, number: existing.number } : {}, abort.signal);
  preparing.then(
    (result) => {
      prepared = result;
      render();
    },
    (err: unknown) => {
      if (!isAbort(err)) console.error('[builder] could not prepare the shared channel', err);
    },
  );
  if (!hasWorker()) {
    void lib.meta.fetchMissing(
      shared.videos.slice(0, PREVIEW).map((v) => v.id),
      () => scheduleRender(),
      abort.signal,
    );
  }

  function scheduleRender(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }

  function videoTitle(id: string, index: number): { text: string; muted: boolean } {
    const fromWorker = prepared?.channel.videos.find((v) => v.id === id)?.title;
    if (fromWorker) return { text: fromWorker, muted: false };
    const meta = lib.meta.get(id);
    if (meta?.title) return { text: meta.title, muted: false };
    if (meta?.unavailable) return { text: t('builder.video.unknown'), muted: true };
    if (lib.meta.isLoading(id) || (hasWorker() && !prepared)) return { text: t('builder.video.loading'), muted: true };
    return { text: t('builder.videoN', index + 1), muted: true };
  }

  function render(): void {
    const videos = prepared ? prepared.channel.videos : shared.videos;
    const count = videos.length;
    const checking = hasWorker() && !prepared;
    const none = !!prepared && count === 0;
    const mode = shared.mode === 'loop' ? t('builder.mode.loopShort') : t('builder.mode.periodsShort');

    const title = handle.root.querySelector('.sheet__title');
    if (title) title.textContent = t('builder.importLink.title');

    const card = h(
      'div',
      { class: 'builder-import__card' },
      channelAvatar(shared.emoji, shared.color, 'lg'),
      h(
        'div',
        { class: 'builder-import__who' },
        h('strong', { class: 'builder-import__name', text: shared.name }),
        shared.description ? h('span', { class: 'builder-import__desc', text: shared.description }) : null,
        h('span', { class: 'builder-import__meta', text: `${t('builder.videos.count', count)} · ${mode}` }),
      ),
    );
    card.style.setProperty('--ch-color', shared.color);

    const first = videos.slice(0, PREVIEW);
    const status = checking
      ? h('p', { class: 'builder-import__status' }, h('span', { class: 'spinner builder-status__spinner', attrs: { 'aria-hidden': 'true' } }), t('builder.importLink.checking'))
      : none
        ? h('p', { class: 'builder-import__status is-warn' }, icon('alert'), t('builder.import.noneAvailable'))
        : prepared?.skipped
          ? h('p', { class: 'builder-import__status' }, icon('info'), t('builder.importLink.skipped', prepared.skipped))
          : null;

    replace(
      body,
      card,
      // Already here (same channel id): the choice is "watch mine" or "replace it", not "add".
      existing
        ? h('p', { class: 'builder-import__exists', id: titleId }, icon('info'), t('builder.importLink.exists', existing.number))
        : h('p', { class: 'builder-import__question', id: titleId, text: t('builder.importLink.question', shared.name, count) }),
      h('div', { attrs: { role: 'status', 'aria-live': 'polite' } }, status),
      first.length
        ? h(
            'section',
            { class: 'builder-import__first', attrs: { 'aria-label': t('builder.importLink.first') } },
            h('h3', { class: 'builder-import__subtitle', text: t('builder.importLink.first') }),
            h(
              'ol',
              { class: 'builder-import__videos' },
              first.map((v, i) => {
                const vt = videoTitle(v.id, i);
                return h(
                  'li',
                  { class: 'builder-import__video' },
                  h('img', {
                    class: 'builder-import__thumb',
                    attrs: { src: thumbnailUrl(v.id), alt: '', loading: 'lazy', decoding: 'async', width: 320, height: 180 },
                  }),
                  h('span', { class: ['builder-import__vtitle', vt.muted && 'is-muted'], text: vt.text }),
                );
              }),
            ),
            count > PREVIEW ? h('p', { class: 'subtle builder-import__more', text: t('builder.importLink.more', count - PREVIEW) }) : null,
          )
        : null,
      h(
        'div',
        { class: 'builder-callout builder-callout--warn', attrs: { role: 'note' } },
        icon('alert'),
        h('div', { class: 'builder-callout__text' }, h('p', { text: t('builder.importLink.warning') })),
      ),
      h('p', { class: 'subtle builder-import__local', text: t('builder.importLink.local') }),
    );

    // Footer: keep the focused button focused across re-renders.
    const focusedAction = (document.activeElement as HTMLElement | null)?.dataset?.action;
    const notNow = h('button', {
      class: 'btn btn--ghost',
      dataset: { action: 'later' },
      attrs: { type: 'button' },
      text: t('builder.importLink.notNow'),
      on: { click: () => handle.close() },
    });
    const confirm = h(
      'button',
      {
        class: 'btn btn--primary',
        dataset: { action: 'add' },
        attrs: { type: 'button', 'aria-busy': busy ? 'true' : null, 'aria-disabled': busy || none ? 'true' : null, 'aria-describedby': titleId },
        on: { click: () => void add() },
      },
      busy ? h('span', { class: 'spinner builder-status__spinner', attrs: { 'aria-hidden': 'true' } }) : icon(existing ? 'refresh' : 'plus'),
      existing ? t('builder.importLink.replace') : t('builder.importLink.add'),
    );
    const mine = existing
      ? h(
          'button',
          {
            class: 'btn btn--outline',
            dataset: { action: 'mine' },
            attrs: { type: 'button' },
            on: {
              click: () => {
                o.onWatchExisting(existing);
                handle.close();
              },
            },
          },
          icon('play'),
          t('builder.importLink.watchMine'),
        )
      : null;
    replace(footer, notNow, mine, confirm);
    if (focusedAction) footer.querySelector<HTMLElement>(`[data-action="${focusedAction}"]`)?.focus({ preventScroll: true });
  }

  async function add(): Promise<void> {
    if (busy || (prepared && !prepared.channel.videos.length)) return;
    if (!existing && lib.isFull()) {
      toast(t('builder.limitChannels', LIMITS.channels), { icon: 'alert' });
      return;
    }
    busy = true;
    render();
    let result: Prepared;
    try {
      result = await preparing;
    } catch (err) {
      if (isAbort(err)) return;
      busy = false;
      toast(t('builder.import.invalid'), { icon: 'alert' });
      render();
      return;
    }
    busy = false;
    if (!result.channel.videos.length) {
      toast(t('builder.import.noneAvailable'), { icon: 'alert' });
      render();
      return;
    }
    const saved = lib.save(result.channel);
    o.onAdded(saved, !!existing, result.skipped);
    handle.close();
  }

  const offLang = onLangChange(() => render());
  const handle = openSheet({
    title: t('builder.importLink.title'),
    className: 'builder-import-sheet',
    body,
    footer,
    onClose: () => {
      abort.abort();
      cancelAnimationFrame(frame);
      offLang();
      o.onClose();
    },
  });
  render();
  // Start on the safe choice: adding someone else's channel is a deliberate click.
  requestAnimationFrame(() => footer.querySelector<HTMLElement>('[data-action="later"]')?.focus({ preventScroll: true }));
  return { close: () => handle.close() };
}
