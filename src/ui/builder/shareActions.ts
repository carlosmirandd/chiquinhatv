/**
 * Share links, JSON export and JSON import of the viewer's channels (DOM side; the formats live in data/share.ts).
 */
import { appRoot } from '../../app/paths';
import {
  buildExportFile,
  encodeShare,
  MAX_FILE_BYTES,
  MAX_SHARE_URL,
  parseExportFile,
  ShareError,
  shareLink,
  type SharedChannel,
} from '../../data/share';
import { displayName, type UserChannel } from '../../data/userChannels';
import { t } from '../../i18n';
import { h } from '../dom';
import { icon } from '../icons';
import { openSheet, toast } from '../overlay';

/** Save a file through a temporary link (no server involved). */
function download(filename: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { attrs: { href: url, download: filename, hidden: true } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Export channels as a JSON file holding only ids and what the viewer typed. */
export function exportChannels(channels: readonly UserChannel[], now: number): void {
  if (!channels.length) return;
  const file = buildExportFile(channels, now);
  const only = channels.length === 1 ? channels[0] : undefined;
  download(only ? `chiquinhatv-canal-${only.number}.json` : 'chiquinhatv-canais.json', `${JSON.stringify(file, null, 2)}\n`);
}

/** Read and validate an export file chosen by the viewer. Throws ShareError. */
export async function readImportFile(file: File): Promise<SharedChannel[]> {
  if (file.size > MAX_FILE_BYTES) throw new ShareError('too-big');
  return parseExportFile(await file.text());
}

function prefersNativeShare(): boolean {
  return typeof navigator.share === 'function' && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/**
 * Share a channel: the system share sheet on phones/tablets, the clipboard elsewhere, and a sheet with the link as a
 * last resort. Links over ~8 KB are refused with an offer to export the file instead.
 */
export async function shareChannel(channel: UserChannel, onExport: () => void): Promise<void> {
  let url: string;
  try {
    url = shareLink(await encodeShare(channel), appRoot());
  } catch (err) {
    console.error('[builder] share failed', err);
    toast(t('builder.share.failed'), { icon: 'alert' });
    return;
  }
  if (url.length > MAX_SHARE_URL) {
    toast(t('builder.share.tooBig'), { icon: 'alert', action: { label: t('builder.export'), run: onExport } });
    return;
  }
  if (prefersNativeShare()) {
    try {
      await navigator.share({ title: displayName(channel), text: t('builder.share.text', channel.name), url });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(t('common.copied'), { icon: 'link' });
    return;
  } catch {}
  openLinkSheet(url);
}

/** Fallback when neither the share sheet nor the clipboard is available: show the link, selected, to copy by hand. */
function openLinkSheet(url: string): void {
  const inputId = `builder-link-${Math.random().toString(36).slice(2, 8)}`;
  const input = h('input', {
    class: 'input builder-link__input',
    id: inputId,
    type: 'url',
    readOnly: true,
    value: url,
    on: { focus: () => input.select() },
  });
  const copy = h(
    'button',
    {
      class: 'btn btn--primary',
      attrs: { type: 'button' },
      on: {
        click: () => {
          input.focus();
          input.select();
          navigator.clipboard
            ?.writeText(url)
            .then(() => toast(t('common.copied'), { icon: 'link' }))
            .catch(() => undefined);
        },
      },
    },
    icon('link'),
    t('builder.share.copy'),
  );
  const handle = openSheet({
    title: t('builder.share.sheetTitle'),
    className: 'builder-link',
    initialFocus: input,
    body: [
      h('p', { class: 'muted', text: t('builder.share.sheetHint') }),
      h('div', { class: 'field' }, h('label', { class: 'field__label', attrs: { for: inputId }, text: t('builder.share.linkLabel') }), input),
    ],
    footer: [
      h('button', { class: 'btn btn--ghost', attrs: { type: 'button' }, text: t('common.close'), on: { click: () => handle.close() } }),
      copy,
    ],
  });
}
