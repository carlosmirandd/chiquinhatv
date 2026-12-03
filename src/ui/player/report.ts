/**
 * "Reportar problema": a small sheet that snapshots what is on air, asks what went wrong and then
 * - sends it anonymously to the Worker (`POST /report`) — only for the official channels (a viewer's own channel is
 *   not ours to fix), and only when the Worker has reports enabled (`GET /` → features.report, read once), and/or
 * - opens a prefilled public GitHub issue (always available).
 * Nothing personal is sent: only the channel, program, video, time and the viewer's own note.
 */
import type { AppContext } from '../../app/context';
import { CONFIG } from '../../config';
import { localTimeZone } from '../../core/time';
import { locale, t, tx } from '../../i18n';
import { h, setText } from '../dom';
import { icon } from '../icons';
import { openSheet, toast } from '../overlay';
import { tunedChannel } from './actions';
import {
  githubIssueUrl,
  livePosition,
  REPORT_KINDS,
  REPORT_NOTE_MAX,
  reportPayload,
  type ReportKind,
  type ReportLabels,
  type ReportSnapshot,
} from './links';
import './strings';

const SEND_TIMEOUT_MS = 10_000;
const FEATURES_TIMEOUT_MS = 5_000;

/** Whether the Worker accepts reports (`GET {workerUrl}/` → `features.report`). Asked once; unknown = assume yes. */
let workerReports: Promise<boolean> | null = null;
function workerAcceptsReports(): Promise<boolean> {
  workerReports ??= (async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), FEATURES_TIMEOUT_MS);
    try {
      const res = await fetch(`${CONFIG.workerUrl}/`, { credentials: 'omit', signal: abort.signal });
      if (!res.ok) return true;
      const data = (await res.json()) as { features?: { report?: unknown } } | null;
      return data?.features?.report !== false;
    } catch {
      return true; // offline or blocked now: the send itself will tell
    } finally {
      clearTimeout(timer);
    }
  })();
  return workerReports;
}

export function openReportSheet(ctx: AppContext): void {
  const slot = ctx.player.slot;
  const channel = slot?.channel ?? tunedChannel(ctx);
  if (!channel) return;

  // Freeze what was on air when the viewer pressed the button (the sheet puts the player in standby).
  const at = ctx.now();
  const snap: ReportSnapshot = {
    channelId: channel.id,
    channelNumber: channel.number,
    channelName: tx(channel.name),
    programId: slot?.airing.programId,
    programTitle: slot ? tx(slot.airing.program.title) : undefined,
    videoId: slot?.episode.id,
    videoTitle: slot?.episode.title,
    videoSeconds: slot && !slot.episode.live ? livePosition(slot, at) : null,
    at,
    localTime: `${new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' }).format(at)} (${localTimeZone()})`,
  };

  let kind: ReportKind = 'broken';
  const uid = Math.random().toString(36).slice(2, 8);
  const kindLabel = (k: ReportKind) => t(`player.report.kind.${k}`);

  const labels = (): ReportLabels => ({
    title: t(
      'player.report.issueTitle',
      snap.channelNumber,
      kindLabel(kind),
      snap.programTitle ?? snap.channelName,
    ),
    kind: t('player.report.field.kind'),
    kindValue: kindLabel(kind),
    channel: t('player.report.field.channel'),
    program: t('player.report.field.program'),
    video: t('player.report.field.video'),
    time: t('player.report.field.time'),
    note: t('player.report.field.note'),
  });

  // --- body
  const note = h('textarea', {
    class: 'textarea player-report__note',
    id: `player-report-note-${uid}`,
    maxLength: REPORT_NOTE_MAX,
    rows: 3,
    placeholder: t('player.report.notePh'),
  });

  const github = h(
    'a',
    { class: 'btn btn--outline', attrs: { target: '_blank', rel: 'noopener' } },
    icon('github'),
    h('span', { text: t('player.report.github') }),
    h('span', { class: 'visually-hidden', text: ` ${t('player.newTab')}` }),
  );
  const refreshLink = () => {
    github.href = githubIssueUrl(CONFIG.repoUrl, snap, note.value, labels());
  };
  note.addEventListener('input', refreshLink);

  const kinds = h(
    'div',
    { class: 'player-report__kinds' },
    REPORT_KINDS.map((k) => {
      const input = h('input', {
        class: 'player-report__radio',
        type: 'radio',
        name: `player-report-${uid}`,
        value: k,
        checked: k === kind,
      });
      input.addEventListener('change', () => {
        if (!input.checked) return;
        kind = k;
        refreshLink();
      });
      return h('label', { class: 'player-report__kind' }, input, h('span', { text: kindLabel(k) }));
    }),
  );

  const summary = h(
    'div',
    { class: 'player-report__summary' },
    h('span', { class: 'player-tile', attrs: { 'aria-hidden': 'true' }, text: String(snap.channelNumber) }),
    h(
      'div',
      { class: 'player-report__what' },
      h('strong', { text: snap.programTitle ?? snap.channelName }),
      h('span', { class: 'player-report__video', text: snap.videoTitle ?? snap.channelName }),
    ),
  );

  const body = [
    h('p', { class: 'muted', text: t('player.report.intro') }),
    summary,
    h(
      'fieldset',
      { class: 'player-report__fieldset' },
      h('legend', { class: 'field__label', text: t('player.report.kind') }),
      kinds,
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { class: 'field__label', attrs: { for: note.id }, text: t('player.report.note') }),
      note,
    ),
    h('p', { class: 'field__hint', text: t('player.report.githubHint') }),
  ];

  // --- footer
  let sending = false;
  const sendLabel = h('span', { text: t('player.report.send') });
  // The anonymous Worker report is for the curated channels only; the GitHub link stays for every channel.
  const send =
    CONFIG.workerUrl && channel.user !== true
      ? h(
          'button',
          {
            class: 'btn btn--primary',
            type: 'button',
            on: {
              click: () => {
                void submit();
              },
            },
          },
          icon('check'),
          sendLabel,
        )
      : null;

  async function submit(): Promise<void> {
    if (sending || !send) return;
    sending = true;
    send.disabled = true;
    setText(sendLabel, t('player.report.sending'));
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), SEND_TIMEOUT_MS);
    try {
      const res = await fetch(`${CONFIG.workerUrl}/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(reportPayload(snap, kind, note.value)),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast(t('player.report.sent'), { icon: 'check' });
      sheet.close();
    } catch {
      toast(t('player.report.failed'), { icon: 'alert' });
      github.focus();
    } finally {
      clearTimeout(timer);
      sending = false;
      send.disabled = false;
      setText(sendLabel, t('player.report.send'));
    }
  }

  // Opening the issue is the whole action: close the sheet once the new tab is on its way.
  github.addEventListener('click', () => {
    refreshLink();
    setTimeout(() => sheet.close(), 0);
  });
  refreshLink();

  const sheet = openSheet({
    title: t('player.report.title'),
    className: 'player-report',
    body,
    footer: send ? [github, send] : [github],
  });

  if (send) {
    void workerAcceptsReports().then((accepts) => {
      if (accepts || !send.isConnected) return;
      const hadFocus = document.activeElement === send;
      send.remove();
      if (hadFocus) github.focus();
    });
  }
}
