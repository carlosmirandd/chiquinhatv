/**
 * "Meus canais": channels the viewer builds from YouTube links, shared by link or file.
 *
 * mountBuilder runs before the grade loads: it restores the viewer's channels at once (setUserContent), so a saved
 * channel can be tuned on start-up. After the grade loads it handles the launch URLs:
 *   ?criar=1                                   → open the wizard
 *   ?share-url=&share-text=&share-title=       → Web Share Target: the wizard with the shared YouTube links
 *   #c=v1.<token>                              → confirm and add a channel received by link
 * Everything else is opened with bus `ui:open {sheet: 'builder', data?: {channelId?, url?}}`.
 * Kids mode has no builder: the entry points carry [data-kids-hide] and requests are ignored.
 */
import './builder.css';
import './strings';

import type { AppContext } from '../../app/context';
import { decodeShare, readShareHash, type SharedChannel } from '../../data/share';
import type { UserChannel } from '../../data/userChannels';
import { findYouTubeLinks } from '../../data/youtubeUrls';
import { onLangChange, t } from '../../i18n';
import { toast } from '../overlay';
import { openImportLink, type ImportLinkHandle } from './importLink';
import { ChannelLibrary } from './library';
import { Manager } from './manager';
import { MetaCache } from './meta';
import { exportChannels, shareChannel } from './shareActions';
import { BuilderSheet } from './sheet';
import { Wizard, type WizardInit } from './wizard';

/** Re-check YouTube data this often while the app stays open (TVs run for days). */
const REFRESH_EVERY = 6 * 3_600_000;
/** Background work starts once the start-up rush is over. */
const IDLE_DELAY = 3000;
const LAUNCH_PARAMS = ['criar', 'share-url', 'share-text', 'share-title'] as const;

interface OpenData {
  channelId?: string;
  url?: string;
}

function readOpenData(data: unknown): OpenData {
  if (!data || typeof data !== 'object') return {};
  const d = data as Record<string, unknown>;
  const out: OpenData = {};
  if (typeof d.channelId === 'string') out.channelId = d.channelId;
  if (typeof d.url === 'string' && d.url.trim()) out.url = d.url.slice(0, 20_000);
  return out;
}

/** Drop the `#c=` part of the address without adding a history entry (a reload must not ask again). */
function clearShareHash(): void {
  if (!location.hash.startsWith('#c=')) return;
  try {
    const url = new URL(location.href);
    url.hash = '';
    history.replaceState(history.state, '', url.href);
  } catch {}
}

export function mountBuilder(ctx: AppContext): void {
  const { bus, store } = ctx;
  const meta = new MetaCache();
  // Restores the saved channels and publishes them to the grade right away.
  const lib = new ChannelLibrary(ctx, meta);
  const sheet = new BuilderSheet();
  let importSheet: ImportLinkHandle | null = null;
  let pendingToken: string | null = null;

  // ---------- views ----------

  const openManager = (force = false) =>
    sheet.show(
      (host) =>
        new Manager({
          ctx,
          lib,
          host,
          onCreate: () => openWizard({}, true),
          onEdit: (channel) => openWizard({ channel }, true),
          onWatch: (channel) => {
            ctx.tune(channel.id);
            sheet.close(true);
          },
        }),
      { force },
    );

  /** `fromHub`: Cancel goes back to the list instead of closing. */
  const openWizard = (init: WizardInit, fromHub = false) =>
    sheet.show(
      (host) =>
        new Wizard(
          {
            ctx,
            lib,
            host,
            onCancel: () => (fromHub && lib.list().length ? openManager(true) : sheet.close(true)),
            onSaved: (channel, created) => saved(channel, created),
          },
          init,
        ),
    );

  const share = (channel: UserChannel) => {
    const current = lib.get(channel.id) ?? channel;
    void shareChannel(current, () => exportChannels([current], ctx.now()));
  };

  function saved(channel: UserChannel, created: boolean): void {
    // Tune while the sheet still covers the player: it starts the new channel live when the sheet closes.
    ctx.tune(channel.id);
    sheet.close(true);
    toast(t(created ? 'builder.created' : 'builder.updated', channel.number), {
      icon: 'check',
      action: { label: t('builder.share'), run: () => share(channel) },
    });
    void lib.fillTitles();
  }

  bus.on('ui:open', ({ sheet: name, data }) => {
    if (name !== 'builder' || store.get().kids) return;
    const { channelId, url } = readOpenData(data);
    const channel = channelId ? lib.get(channelId) : undefined;
    if (channel) openWizard({ channel });
    else if (url) openWizard({ prefill: url });
    else if (lib.list().length) openManager();
    else openWizard({});
  });

  // ---------- runtime ----------

  bus.on('player:duration', ({ videoId, duration }) => lib.learn(videoId, duration));

  onLangChange(() => {
    sheet.rerender();
    // Untitled videos are named "Vídeo 3" / "Video 3" in the guide.
    lib.publish();
  });

  // Entering kids mode closes everything the builder has open.
  store.select(
    (s) => s.kids,
    (kids) => {
      if (!kids) return;
      sheet.close(true);
      importSheet?.close();
    },
  );

  // ---------- shared channel links (#c=) ----------

  function showImport(shared: SharedChannel): void {
    importSheet?.close();
    importSheet = openImportLink({
      lib,
      shared,
      onAdded: (channel, replaced, skipped) => {
        ctx.tune(channel.id);
        toast(t(replaced ? 'builder.replaced' : 'builder.imported', channel.number), {
          icon: 'check',
          action: { label: t('builder.share'), run: () => share(channel) },
        });
        if (skipped) toast(t('builder.result.skipped', skipped), { icon: 'info' });
        void lib.fillTitles();
      },
      onWatchExisting: (channel) => ctx.tune(channel.id),
      onClose: () => {
        importSheet = null;
        clearShareHash();
      },
    });
  }

  async function handleShareHash(): Promise<void> {
    if (!location.hash.startsWith('#c=')) return;
    const token = readShareHash(location.hash);
    if (token !== null && token === pendingToken) return;
    if (store.get().kids) {
      toast(t('builder.kidsBlocked'), { icon: 'info' });
      clearShareHash();
      return;
    }
    if (token === null) {
      toast(t('builder.import.invalid'), { icon: 'alert' });
      clearShareHash();
      return;
    }
    pendingToken = token;
    let shared: SharedChannel;
    try {
      shared = await decodeShare(token);
    } catch {
      if (pendingToken === token) {
        toast(t('builder.import.invalid'), { icon: 'alert' });
        clearShareHash();
      }
      return;
    } finally {
      if (pendingToken === token) pendingToken = null;
    }
    // The address changed while decoding (another link pasted): that one wins.
    if (readShareHash(location.hash) !== token || store.get().kids) return;
    showImport(shared);
  }

  // ---------- launch URLs (?criar=1, Web Share Target) ----------

  function handleLaunchParams(): void {
    let url: URL;
    try {
      url = new URL(location.href);
    } catch {
      return;
    }
    const p = url.searchParams;
    if (!LAUNCH_PARAMS.some((k) => p.has(k))) return;
    const create = p.get('criar');
    const shareParams = [p.get('share-url'), p.get('share-text'), p.get('share-title')];
    for (const k of LAUNCH_PARAMS) p.delete(k);
    history.replaceState(history.state, '', url.href);

    if (store.get().kids) {
      toast(t('builder.kidsBlocked'), { icon: 'info' });
      return;
    }
    if (shareParams.some((v) => v !== null)) {
      // Android shares the link in "text" (sometimes with the video title around it): pick out the YouTube links.
      const links = findYouTubeLinks(...shareParams);
      if (links.length) openWizard({ prefill: links.join('\n') });
      else toast(t('builder.shareTarget.none'), { icon: 'info' });
      return;
    }
    if (create !== null && create !== '0' && create !== 'false') openWizard({});
  }

  // ---------- after the grade loads ----------

  const whenGradeReady = (run: () => void) => {
    if (ctx.grade.loaded) {
      setTimeout(run, 0);
      return;
    }
    const off = bus.on('grade:changed', () => {
      off();
      // Let main.ts tune the start-up channel first (it runs right after the grade resolves).
      setTimeout(run, 0);
    });
  };

  whenGradeReady(() => {
    // Curated channels may have taken numbers used by the viewer's channels (901+): move those out of the way.
    lib.fixNumberConflicts();
    handleLaunchParams();
    void handleShareHash();
    window.addEventListener('hashchange', () => void handleShareHash());

    // YouTube data: re-check what is older than a week (Worker), or fetch titles for display (oEmbed).
    const refresh = () => {
      void lib.refreshStale();
      void lib.fillTitles();
    };
    setTimeout(refresh, IDLE_DELAY);
    setInterval(refresh, REFRESH_EVERY);
  });
}
