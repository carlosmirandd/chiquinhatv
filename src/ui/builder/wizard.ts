/**
 * The create/edit wizard, in three steps:
 *   1. name, emoji, color and language (with a preview of how the channel shows in the guide);
 *   2. content: YouTube links pasted one per line, resolved through the Worker (titles + durations) or oEmbed
 *      (titles; durations estimated and healed by the player), shown as a reorderable list;
 *   3. schedule: loop all day, or by period of the day, with a live preview of what would be on air now.
 */
import type { AppContext } from '../../app/context';
import { resolveSlot, type Programs } from '../../core/schedule';
import { formatClock, formatDuration, localTimeZone, zonedParts } from '../../core/time';
import {
  COLORS,
  EMOJIS,
  ESTIMATED_DURATION,
  LIMITS,
  newChannelId,
  PERIODS,
  sourceKey,
  toGradeContent,
  videoStats,
  type ScheduleMode,
  type SourceKey,
  type UserChannel,
  type UserSource,
  type UserVideo,
} from '../../data/userChannels';
import { splitPastedText, thumbnailUrl } from '../../data/youtubeUrls';
import { locale, t, tx } from '../../i18n';
import type { Channel, LiveSlot } from '../../types';
import { h, replace, setAttr, setText } from '../dom';
import { icon, type IconName } from '../icons';
import { toast } from '../overlay';
import {
  addVideos,
  draftFromChannel,
  draftSnapshot,
  draftToChannel,
  identityError,
  moveVideo,
  newDraft,
  removeVideoAt,
  setPeriodSource,
  videosOfSource,
  type AddResult,
  type Draft,
} from './draft';
import type { ChannelLibrary } from './library';
import { enableDrag } from './reorder';
import {
  hasWorker,
  isAbort,
  mapLimit,
  ResolverError,
  workerPlaylist,
  workerVideos,
  WORKER_DOCS_URL,
  type RemoteVideo,
} from './resolver';
import type { BuilderView, ViewHost } from './sheet';
import { channelAvatar, focusEl, formatTotal, uid } from './util';

type Step = 1 | 2 | 3;
const STEP_KEYS = ['builder.step.identity', 'builder.step.content', 'builder.step.schedule'] as const;

export interface WizardInit {
  /** Edit this channel (otherwise a new one is created). */
  channel?: UserChannel;
  /** Links to import right away (from ?share-url, ui:open {url}…). */
  prefill?: string;
}

export interface WizardDeps {
  ctx: AppContext;
  lib: ChannelLibrary;
  host: ViewHost;
  /** Leave without saving (back to the list, or close). */
  onCancel(): void;
  onSaved(channel: UserChannel, created: boolean): void;
}

/** What happened to the last batch of pasted links. */
interface AddReport {
  added: number;
  duplicates: number;
  skipped: number;
  unchecked: number;
  overLimit: number;
  videoOnly: number;
  shorts: number;
  channelLinks: number;
  invalid: number;
  playlistErrors: number;
  serviceErrors: number;
  /** The Worker is out of YouTube quota (503) or rate-limited (429): try again later. */
  quotaErrors: number;
  leftover: number;
}

type Checked = { state: 'ok' | 'unknown'; video: UserVideo } | { state: 'unavailable' };

function emptyReport(): AddReport {
  return {
    added: 0,
    duplicates: 0,
    skipped: 0,
    unchecked: 0,
    overLimit: 0,
    videoOnly: 0,
    shorts: 0,
    channelLinks: 0,
    invalid: 0,
    playlistErrors: 0,
    serviceErrors: 0,
    quotaErrors: 0,
    leftover: 0,
  };
}

function remoteToVideo(v: RemoteVideo, now: number): UserVideo {
  const video: UserVideo = { id: v.id, src: '', fetchedAt: now };
  if (v.title) video.title = v.title;
  if (v.author) video.author = v.author;
  if (v.live) video.live = true;
  else if (v.duration) Object.assign(video, { duration: v.duration, durationAt: now });
  return video;
}

interface StepElements {
  name?: HTMLInputElement;
  nameError?: HTMLElement;
  nameCounter?: HTMLElement;
  cardAvatar?: HTMLElement;
  cardName?: HTMLElement;
  cardDesc?: HTMLElement;
  card?: HTMLElement;
  paste?: HTMLTextAreaElement;
  add?: HTMLButtonElement;
  status?: HTMLElement;
  callout?: HTMLElement;
  list?: HTMLOListElement;
  empty?: HTMLElement;
  totals?: HTMLElement;
  estimated?: HTMLElement;
  videosError?: HTMLElement;
  next?: HTMLButtonElement;
  preview?: HTMLElement;
  progress?: HTMLElement;
  heading?: HTMLElement;
}

export class Wizard implements BuilderView {
  private draft: Draft;
  private initial: string;
  private readonly editing: boolean;
  private readonly timezone: string;
  private step: Step = 1;
  /** Pending "leave" action while the discard prompt is shown. */
  private discard: (() => void) | null = null;
  private nameError = false;
  private videosError = false;

  // Step 2
  private pasteValue = '';
  private busy = false;
  private progress: { done: number; total: number } | null = null;
  private report: AddReport | null = null;
  private needsWorker = false;
  private addAbort: AbortController | null = null;
  private metaAbort = new AbortController();
  private grabbed: number | null = null;
  private listTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly gripHintId = uid('grip-hint');

  // Step 3
  private previewCache: { channel: Channel; programs: Programs } | null = null;
  private previewKey = '';
  private offTick: (() => void) | null = null;

  private els: StepElements = {};

  constructor(
    private readonly deps: WizardDeps,
    init: WizardInit = {},
  ) {
    this.editing = !!init.channel;
    this.timezone = init.channel?.timezone ?? localTimeZone();
    const lang = deps.ctx.store.get().lang;
    this.draft = init.channel ? draftFromChannel(init.channel) : newDraft(lang);
    this.initial = draftSnapshot(this.draft);
    if (init.prefill) void this.addText(init.prefill);
  }

  // ---------- BuilderView ----------

  render(): void {
    const { host } = this.deps;
    host.setTitle(this.editing ? t('builder.title.edit', this.draft.number ?? 0) : t('builder.title.create'));
    this.stopTick();
    this.els = {};
    const step = this.step === 1 ? this.renderIdentity() : this.step === 2 ? this.renderContent() : this.renderSchedule();
    replace(host.body, this.discard ? this.renderDiscard() : null, this.renderStepper(), step);
    host.setFooter(...this.renderFooter());
    if (this.step === 3) this.startTick();
  }

  focus(): void {
    if (this.discard) return;
    if (this.step === 1 && !this.editing) focusEl(this.els.name);
    else focusEl(this.els.heading);
  }

  canLeave(proceed: () => void): boolean {
    if (!this.isDirty()) return true;
    this.discard = proceed;
    this.render();
    requestAnimationFrame(() => this.deps.host.body.querySelector<HTMLElement>('.builder-discard__keep')?.focus());
    return false;
  }

  destroy(): void {
    this.addAbort?.abort();
    this.metaAbort.abort();
    this.stopTick();
    clearTimeout(this.listTimer);
  }

  // ---------- state helpers ----------

  private isDirty(): boolean {
    return draftSnapshot(this.draft) !== this.initial;
  }

  private canReach(step: Step): boolean {
    if (step === 1) return true;
    if (identityError(this.draft)) return false;
    return step === 2 || this.draft.videos.length > 0;
  }

  private goTo(target: number): void {
    const step = Math.max(1, Math.min(3, target)) as Step;
    if (step === this.step) return;
    if (step > this.step) {
      if (identityError(this.draft)) {
        this.nameError = true;
        if (this.step !== 1) {
          this.step = 1;
          this.render();
        } else this.updateIdentity();
        focusEl(this.els.name);
        return;
      }
      if (step === 3 && !this.draft.videos.length) {
        this.videosError = true;
        if (this.step !== 2) {
          this.step = 2;
          this.render();
        } else this.updateVideosError();
        focusEl(this.els.paste);
        return;
      }
    }
    this.grabbed = null;
    this.step = step;
    this.render();
    // A new step starts at the top (stepper visible), not where the previous one was scrolled to.
    const scroller = this.deps.host.body.closest<HTMLElement>('.sheet');
    if (scroller) scroller.scrollTop = 0;
    focusEl(this.els.heading);
    this.deps.host.announce(t('builder.stepOf', step, 3, t(STEP_KEYS[step - 1] as string)));
  }

  private cancel(): void {
    if (this.canLeave(() => this.deps.onCancel())) this.deps.onCancel();
  }

  private save(): void {
    if (identityError(this.draft)) return this.goTo(1);
    if (!this.draft.videos.length) {
      this.videosError = true;
      this.step = 2;
      this.render();
      focusEl(this.els.paste);
      return;
    }
    const { lib, ctx } = this.deps;
    if (!this.draft.id && lib.isFull()) {
      toast(t('builder.limitChannels', LIMITS.channels), { icon: 'alert' });
      return;
    }
    this.addAbort?.abort();
    const created = !this.draft.id;
    const channel = draftToChannel(this.draft, {
      id: this.draft.id ?? lib.freshId(newChannelId()),
      number: this.draft.number ?? lib.nextNumber(),
      timezone: this.timezone,
      now: ctx.now(),
    });
    const saved = lib.save(channel);
    this.initial = draftSnapshot(this.draft);
    this.deps.onSaved(saved, created);
  }

  // ---------- chrome ----------

  private renderDiscard(): HTMLElement {
    const titleId = uid('discard');
    const keep = h('button', {
      class: 'btn btn--primary builder-discard__keep',
      attrs: { type: 'button' },
      text: t('builder.discard.keep'),
      on: {
        click: () => {
          this.discard = null;
          this.render();
          this.focus();
        },
      },
    });
    const drop = h('button', {
      class: 'btn btn--danger',
      attrs: { type: 'button' },
      text: t('builder.discard.confirm'),
      on: {
        click: () => {
          const proceed = this.discard;
          this.discard = null;
          this.initial = draftSnapshot(this.draft);
          proceed?.();
        },
      },
    });
    return h(
      'div',
      { class: 'builder-discard', attrs: { role: 'alertdialog', 'aria-labelledby': titleId } },
      icon('alert'),
      h('div', { class: 'builder-discard__text' }, h('strong', { id: titleId, text: t('builder.discard.title') }), h('p', { class: 'muted', text: t('builder.discard.text') })),
      h('div', { class: 'builder-discard__actions' }, drop, keep),
    );
  }

  private renderStepper(): HTMLElement {
    return h(
      'ol',
      { class: 'builder-steps', attrs: { 'aria-label': t('builder.steps') } },
      STEP_KEYS.map((key, i) => {
        const n = (i + 1) as Step;
        const current = n === this.step;
        const done = n < this.step;
        return h(
          'li',
          { class: ['builder-steps__item', current && 'is-current', done && 'is-done'] },
          h(
            'button',
            {
              class: 'builder-steps__btn',
              attrs: {
                type: 'button',
                'aria-current': current ? 'step' : null,
                'aria-label': t('builder.stepOf', n, 3, t(key)),
                disabled: !current && !this.canReach(n),
              },
              on: { click: () => this.goTo(n) },
            },
            h('span', { class: 'builder-steps__num', attrs: { 'aria-hidden': 'true' } }, done ? icon('check') : String(n)),
            h('span', { class: 'builder-steps__label', attrs: { 'aria-hidden': 'true' }, text: t(key) }),
          ),
        );
      }),
    );
  }

  private renderFooter(): Node[] {
    const back =
      this.step === 1
        ? h('button', { class: 'btn btn--ghost', attrs: { type: 'button' }, text: t('common.cancel'), on: { click: () => this.cancel() } })
        : h('button', { class: 'btn btn--ghost', attrs: { type: 'button' }, on: { click: () => this.goTo(this.step - 1) } }, icon('chevronLeft'), t('common.back'));
    const next =
      this.step < 3
        ? h('button', { class: 'btn btn--primary', attrs: { type: 'button' }, on: { click: () => this.goTo(this.step + 1) } }, t('builder.next'), icon('chevronRight'))
        : h(
            'button',
            { class: 'btn btn--primary', attrs: { type: 'button' }, on: { click: () => this.save() } },
            icon('check'),
            this.editing ? t('builder.saveEdit') : t('builder.saveCreate'),
          );
    this.els.next = next;
    this.syncBusy();
    return [h('div', { class: 'builder__footer-start' }, back), h('div', { class: 'builder__footer-end' }, next)];
  }

  private heading(text: string): HTMLElement {
    const el = h('h3', { class: 'builder-step__title', id: uid('step'), attrs: { tabindex: '-1' }, text });
    this.els.heading = el;
    return el;
  }

  // ---------- step 1: identity ----------

  private renderIdentity(): HTMLElement {
    const d = this.draft;
    const nameId = uid('name');
    const counterId = uid('name-count');
    const errorId = uid('name-error');
    const descId = uid('desc');

    const name = h('input', {
      class: 'input',
      id: nameId,
      type: 'text',
      value: d.name,
      maxLength: LIMITS.name,
      autocomplete: 'off',
      attrs: {
        placeholder: t('builder.name.placeholder'),
        'aria-describedby': `${counterId} ${errorId}`,
        'aria-required': 'true',
        enterkeyhint: 'next',
      },
      on: {
        input: () => {
          d.name = name.value;
          if (this.nameError && !identityError(d)) this.nameError = false;
          this.updateIdentity();
        },
        keydown: (e) => {
          if ((e as KeyboardEvent).key === 'Enter') {
            e.preventDefault();
            this.goTo(2);
          }
        },
      },
    });
    const counter = h('span', { class: 'field__hint builder-counter', id: counterId });
    const error = h('p', { class: 'builder-error', id: errorId, attrs: { 'aria-live': 'polite' } });
    this.els.name = name;
    this.els.nameCounter = counter;
    this.els.nameError = error;

    const desc = h('textarea', {
      class: 'textarea builder-desc',
      id: descId,
      value: d.description,
      maxLength: LIMITS.description,
      rows: 2,
      attrs: { placeholder: t('builder.description.placeholder') },
      on: {
        input: () => {
          d.description = desc.value;
          this.updateIdentity();
        },
      },
    });

    const emojiName = uid('emoji');
    const emojis = EMOJIS.includes(d.emoji) ? EMOJIS : [d.emoji, ...EMOJIS];
    const emojiField = h(
      'fieldset',
      { class: 'builder-fieldset' },
      h('legend', { class: 'field__label', text: t('builder.emoji.label') }),
      h(
        'div',
        { class: 'builder-emojis' },
        emojis.map((e) =>
          h(
            'label',
            { class: 'builder-emoji' },
            h('input', {
              class: 'builder-radio',
              type: 'radio',
              name: emojiName,
              value: e,
              checked: e === d.emoji,
              attrs: { 'aria-label': e },
              on: {
                change: () => {
                  d.emoji = e;
                  this.updateIdentity();
                },
              },
            }),
            h('span', { class: 'builder-emoji__face', attrs: { 'aria-hidden': 'true' }, text: e }),
          ),
        ),
      ),
    );

    const colorName = uid('color');
    const colorField = h(
      'fieldset',
      { class: 'builder-fieldset' },
      h('legend', { class: 'field__label', text: t('builder.color.label') }),
      h(
        'div',
        { class: 'builder-colors' },
        COLORS.map((c) => {
          const swatch = h('span', { class: 'builder-color__swatch', attrs: { 'aria-hidden': 'true' } });
          swatch.style.setProperty('--ch-color', c.value);
          return h(
            'label',
            { class: 'builder-color', attrs: { title: tx(c.name) } },
            h('input', {
              class: 'builder-radio',
              type: 'radio',
              name: colorName,
              value: c.value,
              checked: c.value === d.color,
              attrs: { 'aria-label': tx(c.name) },
              on: {
                change: () => {
                  d.color = c.value;
                  this.updateIdentity();
                },
              },
            }),
            swatch,
          );
        }),
      ),
    );

    const langName = uid('lang');
    const langs: [Draft['lang'], string][] = [
      ['pt', t('lang.pt')],
      ['en', t('lang.en')],
      ['multi', t('builder.lang.multi')],
    ];
    const langField = h(
      'fieldset',
      { class: 'builder-fieldset' },
      h('legend', { class: 'field__label', text: t('builder.lang.label') }),
      h(
        'div',
        { class: 'builder-segmented' },
        langs.map(([value, label]) =>
          h(
            'label',
            { class: 'builder-segmented__option' },
            h('input', {
              class: 'builder-radio',
              type: 'radio',
              name: langName,
              value,
              checked: d.lang === value,
              on: { change: () => (d.lang = value) },
            }),
            h('span', { text: label }),
          ),
        ),
      ),
    );

    const card = this.renderGuideCard();
    const section = h(
      'section',
      { class: 'builder-step builder-step--identity' },
      this.heading(t('builder.identity.heading')),
      h(
        'div',
        { class: 'builder-identity' },
        h(
          'div',
          { class: 'builder-identity__form' },
          h('div', { class: 'field' }, h('label', { class: 'field__label', attrs: { for: nameId }, text: t('builder.name.label') }), name, h('div', { class: 'builder-field-foot' }, error, counter)),
          h('div', { class: 'field' }, h('label', { class: 'field__label', attrs: { for: descId }, text: t('builder.description.label') }), desc),
          emojiField,
          colorField,
          langField,
        ),
        h('aside', { class: 'builder-identity__preview' }, h('p', { class: 'builder-identity__label', text: t('builder.preview.card') }), card),
      ),
    );
    this.updateIdentity();
    return section;
  }

  /** A miniature of the guide row: number, emoji "logo", name, on the channel color. */
  private renderGuideCard(): HTMLElement {
    const avatar = channelAvatar(this.draft.emoji, this.draft.color, 'lg');
    const name = h('strong', { class: 'builder-card-preview__name' });
    const desc = h('span', { class: 'builder-card-preview__desc' });
    const number = this.draft.number ?? this.deps.lib.nextNumber();
    const card = h(
      'div',
      { class: 'builder-card-preview', attrs: { 'aria-hidden': 'true' } },
      h('span', { class: 'builder-card-preview__num', text: String(number) }),
      avatar,
      h('span', { class: 'builder-card-preview__text' }, name, desc),
    );
    this.els.card = card;
    this.els.cardAvatar = avatar;
    this.els.cardName = name;
    this.els.cardDesc = desc;
    return card;
  }

  private updateIdentity(): void {
    const d = this.draft;
    const e = this.els;
    if (e.nameCounter) setText(e.nameCounter, t('builder.counter', d.name.length, LIMITS.name));
    if (e.nameError) setText(e.nameError, this.nameError ? t('builder.name.required') : '');
    if (e.name) setAttr(e.name, 'aria-invalid', this.nameError ? 'true' : null);
    if (e.cardName) setText(e.cardName, d.name.trim() || t('builder.name.placeholder'));
    if (e.cardName) e.cardName.classList.toggle('is-placeholder', !d.name.trim());
    if (e.cardDesc) setText(e.cardDesc, d.description.trim());
    if (e.cardAvatar) {
      setText(e.cardAvatar, d.emoji);
      e.cardAvatar.style.setProperty('--ch-color', d.color);
    }
    e.card?.style.setProperty('--ch-color', d.color);
  }

  // ---------- step 2: content ----------

  private renderContent(): HTMLElement {
    const pasteId = uid('paste');
    const hintId = uid('paste-hint');
    const listHeadingId = uid('list');

    const paste = h('textarea', {
      class: 'textarea builder-paste__input',
      id: pasteId,
      value: this.pasteValue,
      rows: 3,
      spellcheck: false,
      attrs: {
        placeholder: t('builder.paste.placeholder'),
        'aria-describedby': hintId,
        autocomplete: 'off',
        autocapitalize: 'off',
        wrap: 'off',
      },
      on: {
        input: () => (this.pasteValue = paste.value),
        paste: () =>
          setTimeout(() => {
            this.pasteValue = paste.value;
            // Pasting links adds them right away; typing still needs the button (or Ctrl+Enter).
            if (splitPastedText(paste.value).some((l) => l.parsed.kind !== 'invalid')) void this.addText(paste.value);
          }, 0),
        keydown: (e) => {
          const k = e as KeyboardEvent;
          if (k.key === 'Enter' && (k.ctrlKey || k.metaKey)) {
            e.preventDefault();
            void this.addText(paste.value);
          }
        },
      },
    });
    const add = h(
      'button',
      { class: 'btn btn--primary', attrs: { type: 'button' }, on: { click: () => void this.addText(paste.value) } },
      icon('plus'),
      t('builder.add'),
    );
    const status = h('div', { class: 'builder-status', attrs: { role: 'status', 'aria-live': 'polite' } });
    const callout = h(
      'div',
      { class: 'builder-callout', attrs: { role: 'note' } },
      icon('info'),
      h(
        'div',
        { class: 'builder-callout__text' },
        h('strong', { text: t('builder.needsWorker.title') }),
        h('p', { text: t('builder.needsWorker.text') }),
        h(
          'a',
          { class: 'builder-callout__link', attrs: { href: WORKER_DOCS_URL, target: '_blank', rel: 'noopener noreferrer' } },
          t('builder.needsWorker.link'),
          icon('external'),
        ),
      ),
    );
    const list = h('ol', { class: 'builder-videos', attrs: { 'aria-labelledby': listHeadingId, 'aria-describedby': this.gripHintId } });
    const empty = h('p', { class: 'builder-videos__empty', text: t('builder.list.empty') });
    const totals = h('span', { class: 'builder-list-head__total' });
    const estimated = h('p', { class: 'builder-list-head__note subtle', text: t('builder.list.estimated') });
    const videosError = h('p', { class: 'builder-error', attrs: { 'aria-live': 'polite' } });

    enableDrag({
      list,
      handleSelector: '.builder-video__grip',
      itemSelector: '.builder-video',
      scroller: () => this.deps.host.body.closest('.sheet'),
      onDrop: (from, to) => {
        this.grabbed = null;
        moveVideo(this.draft, from, to);
        this.renderList();
        this.deps.host.announce(t('builder.video.dropped', to + 1, this.draft.videos.length));
        focusEl(this.gripAt(to));
      },
    });

    Object.assign(this.els, { paste, add, status, callout, list, empty, totals, estimated, videosError });

    const section = h(
      'section',
      { class: 'builder-step builder-step--content' },
      this.heading(t('builder.content.heading')),
      h('p', { class: 'muted', text: t('builder.content.intro') }),
      h(
        'div',
        { class: 'builder-paste' },
        h('label', { class: 'visually-hidden', attrs: { for: pasteId }, text: t('builder.paste.label') }),
        paste,
        h('div', { class: 'builder-paste__foot' }, h('span', { class: 'field__hint', id: hintId, text: t('builder.paste.hint') }), add),
      ),
      status,
      callout,
      h(
        'div',
        { class: 'builder-list-head' },
        h('h4', { class: 'builder-list-head__title', id: listHeadingId, text: t('builder.list.heading') }),
        totals,
      ),
      estimated,
      videosError,
      h('p', { class: 'visually-hidden', id: this.gripHintId, text: t('builder.video.gripHint') }),
      list,
      empty,
    );
    this.renderStatus();
    this.renderList();
    this.updateVideosError();
    this.fetchMissingTitles();
    return section;
  }

  private gripAt(index: number): HTMLElement | null {
    return this.els.list?.querySelector<HTMLElement>(`.builder-video[data-index="${index}"] .builder-video__grip`) ?? null;
  }

  private sourceLabel(key: SourceKey): string {
    const source = this.draft.sources.find((s) => sourceKey(s.type, s.id) === key);
    if (source?.type === 'playlist') {
      return source.title ? t('builder.source.playlistNamed', source.title) : t('builder.source.playlist');
    }
    return t('builder.source.video');
  }

  private videoTitle(v: UserVideo): { text: string; state: 'ok' | 'loading' | 'unknown' } {
    if (v.title) return { text: v.title, state: 'ok' };
    const meta = this.deps.lib.meta.get(v.id);
    if (meta?.title) return { text: meta.title, state: 'ok' };
    if (this.deps.lib.meta.isLoading(v.id)) return { text: t('builder.video.loading'), state: 'loading' };
    return { text: t('builder.video.unknown'), state: 'unknown' };
  }

  /** Titles for display (session cache): channels imported without titles, or edited after a reload. */
  private fetchMissingTitles(): void {
    const ids = this.draft.videos.filter((v) => !v.title && !this.deps.lib.meta.get(v.id)).map((v) => v.id);
    if (!ids.length) return;
    void this.deps.lib.meta.fetchMissing(ids, () => this.scheduleListRefresh(), this.metaAbort.signal);
    this.scheduleListRefresh();
  }

  /**
   * The viewer is moving a row (keyboard grab, or a pointer drag: reorder.ts marks the list `is-sorting`). Re-rendering
   * then would steal focus, or replace the dragged row and lose the move.
   */
  private isReordering(): boolean {
    return this.grabbed !== null || !!this.els.list?.classList.contains('is-sorting');
  }

  /** Re-render the list soon, keeping focus; while a row is being moved, only once it is let go. */
  private scheduleListRefresh(): void {
    if (this.listTimer !== undefined) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = undefined;
      if (this.step !== 2 || !this.els.list) return;
      if (this.isReordering()) return this.scheduleListRefresh();
      const focused = document.activeElement;
      const row = focused instanceof HTMLElement ? focused.closest<HTMLElement>('.builder-video') : null;
      const index = row?.dataset.index;
      const cls = focused instanceof HTMLElement ? [...focused.classList].find((c) => c.startsWith('builder-video__')) : undefined;
      this.renderList();
      if (index !== undefined && cls) focusEl(this.els.list.querySelector<HTMLElement>(`.builder-video[data-index="${index}"] .${cls}`));
    }, 300);
  }

  private renderList(): void {
    const { list, empty } = this.els;
    if (!list || !empty) return;
    const videos = this.draft.videos;
    replace(list, videos.map((v, i) => this.renderRow(v, i, videos.length)));
    list.hidden = !videos.length;
    empty.hidden = videos.length > 0;
    const stats = videoStats(videos);
    if (this.els.totals) setText(this.els.totals, videos.length ? t('builder.list.total', stats.videos, formatTotal(stats.seconds)) : '');
    if (this.els.estimated) this.els.estimated.hidden = !stats.estimated;
    this.updateVideosError();
  }

  private renderRow(v: UserVideo, index: number, total: number): HTMLLIElement {
    const title = this.videoTitle(v);
    const estimated = !v.live && v.duration === undefined;
    const duration = v.live ? t('common.live') : formatDuration(v.duration ?? ESTIMATED_DURATION);
    const button = (cls: string, name: IconName, label: string, disabled: boolean, run: () => void) =>
      h(
        'button',
        {
          class: ['icon-btn', cls],
          attrs: { type: 'button', 'aria-label': label, title: label, disabled },
          on: { click: run },
        },
        icon(name),
      );

    const grip = h(
      'button',
      {
        class: 'builder-video__grip',
        attrs: {
          type: 'button',
          'aria-label': t('builder.video.grip', title.text, index + 1, total),
          'aria-pressed': this.grabbed === index ? 'true' : 'false',
          'aria-describedby': this.gripHintId,
        },
        on: { keydown: (e) => this.onGripKey(e as KeyboardEvent, index) },
      },
      icon('grip'),
    );

    return h(
      'li',
      { class: ['builder-video', this.grabbed === index && 'is-grabbed'], dataset: { index } },
      grip,
      h('img', {
        class: 'builder-video__thumb',
        attrs: { src: thumbnailUrl(v.id), alt: '', loading: 'lazy', decoding: 'async', width: 320, height: 180 },
      }),
      h(
        'div',
        { class: 'builder-video__text' },
        h('span', { class: ['builder-video__title', title.state !== 'ok' && 'is-muted'], text: title.text }),
        h(
          'span',
          { class: 'builder-video__meta' },
          h('span', { class: 'builder-video__source', text: this.sourceLabel(v.src) }),
          h(
            'span',
            {
              class: ['builder-video__duration', estimated && 'is-estimated', v.live && 'is-live'],
              attrs: estimated ? { title: t('builder.video.estimatedTitle') } : undefined,
            },
            estimated ? `≈ ${duration}` : duration,
            estimated ? h('span', { class: 'builder-video__est', text: ` ${t('builder.video.estimated')}` }) : null,
          ),
        ),
      ),
      h(
        'div',
        { class: 'builder-video__actions' },
        button('builder-video__up', 'chevronUp', t('builder.video.up', title.text), index === 0, () => this.moveBy(index, -1, 'builder-video__up')),
        button('builder-video__down', 'chevronDown', t('builder.video.down', title.text), index === total - 1, () =>
          this.moveBy(index, 1, 'builder-video__down'),
        ),
        button('builder-video__remove', 'close', t('builder.video.remove', title.text), false, () => this.removeAt(index, title.text)),
      ),
    );
  }

  private moveBy(index: number, delta: number, focusClass: string): void {
    const to = index + delta;
    if (!moveVideo(this.draft, index, to)) return;
    this.grabbed = null;
    this.renderList();
    const total = this.draft.videos.length;
    this.deps.host.announce(t('builder.video.moved', to + 1, total));
    const btn = this.els.list?.querySelector<HTMLButtonElement>(`.builder-video[data-index="${to}"] .${focusClass}`);
    focusEl(btn && !btn.disabled ? btn : this.gripAt(to));
  }

  private removeAt(index: number, title: string): void {
    if (!removeVideoAt(this.draft, index)) return;
    this.grabbed = null;
    this.previewCache = null;
    this.renderList();
    this.deps.host.announce(t('builder.video.removed', title));
    const total = this.draft.videos.length;
    const next = this.els.list?.querySelector<HTMLElement>(
      `.builder-video[data-index="${Math.min(index, total - 1)}"] .builder-video__remove`,
    );
    focusEl(next ?? this.els.paste);
  }

  /** Keyboard reordering on the grip: Space/Enter grabs and drops, arrows move, Escape drops. */
  private onGripKey(e: KeyboardEvent, index: number): void {
    const total = this.draft.videos.length;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (this.grabbed === index) {
        this.grabbed = null;
        this.deps.host.announce(t('builder.video.dropped', index + 1, total));
      } else {
        this.grabbed = index;
        this.deps.host.announce(t('builder.video.grabbed', index + 1, total));
      }
      this.renderList();
      focusEl(this.gripAt(index));
      return;
    }
    if (this.grabbed !== index) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.grabbed = null;
      this.renderList();
      focusEl(this.gripAt(index));
      return;
    }
    const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : e.key === 'Home' ? -index : e.key === 'End' ? total - 1 - index : 0;
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    const to = index + delta;
    if (!moveVideo(this.draft, index, to)) return;
    this.grabbed = to;
    this.renderList();
    this.deps.host.announce(t('builder.video.moved', to + 1, total));
    focusEl(this.gripAt(to));
  }

  private updateVideosError(): void {
    if (this.videosError && this.draft.videos.length) this.videosError = false;
    if (this.els.videosError) setText(this.els.videosError, this.videosError ? t('builder.videos.required') : '');
  }

  private syncBusy(): void {
    const { add, next, list } = this.els;
    if (add) {
      add.disabled = this.busy;
      setAttr(add, 'aria-busy', this.busy ? 'true' : null);
    }
    if (next && this.step === 2) next.disabled = this.busy;
    if (list) setAttr(list, 'aria-busy', this.busy ? 'true' : null);
  }

  private renderStatus(): void {
    const { status, callout } = this.els;
    if (callout) callout.hidden = !this.needsWorker;
    if (!status) return;
    if (this.busy && this.progress) {
      replace(status, h('span', { class: 'spinner builder-status__spinner', attrs: { 'aria-hidden': 'true' } }), t('builder.checking', this.progress.done, this.progress.total));
      status.dataset.tone = 'busy';
      return;
    }
    const r = this.report;
    if (!r) {
      replace(status);
      status.dataset.tone = '';
      return;
    }
    const lines: string[] = [];
    if (r.added) lines.push(t('builder.result.added', r.added));
    if (r.duplicates) lines.push(t('builder.result.duplicates', r.duplicates));
    if (r.skipped) lines.push(t('builder.result.skipped', r.skipped));
    if (r.unchecked) lines.push(t('builder.result.unchecked', r.unchecked));
    if (r.videoOnly) lines.push(t('builder.result.playlistVideoOnly'));
    if (r.shorts) lines.push(t('builder.result.shorts', r.shorts));
    if (r.channelLinks) lines.push(t('builder.result.channel'));
    if (r.invalid) lines.push(t('builder.result.invalid', r.invalid));
    if (r.playlistErrors) lines.push(t('builder.result.playlistError'));
    if (r.serviceErrors) lines.push(t('builder.result.serviceError'));
    if (r.quotaErrors) lines.push(t('builder.result.quotaError'));
    if (r.overLimit) lines.push(t('builder.result.limit', LIMITS.videos));
    if (r.leftover) lines.push(t('builder.result.leftInBox'));
    if (!lines.length && !this.needsWorker) lines.push(t('builder.result.nothing'));
    status.dataset.tone = r.added ? 'ok' : 'warn';
    replace(
      status,
      lines.length ? icon(r.added ? 'check' : 'info') : null,
      h('ul', { class: 'builder-status__lines' }, lines.map((line) => h('li', { text: line }))),
    );
  }

  /**
   * Resolve pasted links and append the videos. Runs in the background (the viewer may move between steps); the
   * lines that could not be used are put back in the text box.
   */
  private async addText(text: string): Promise<void> {
    if (this.busy) return;
    const lines = splitPastedText(text);
    if (!lines.length) {
      this.report = emptyReport();
      this.renderStatus();
      return;
    }
    const { ctx } = this.deps;
    const report = emptyReport();
    const leftover: string[] = [];
    let needsWorker = false;

    type Task = { kind: 'videos'; ids: string[]; raws: string[] } | { kind: 'playlist'; id: string; raw: string };
    const tasks: Task[] = [];
    const pushVideo = (id: string, raw: string) => {
      const last = tasks[tasks.length - 1];
      if (last?.kind === 'videos' && last.ids.length < 50) {
        last.ids.push(id);
        last.raws.push(raw);
      } else tasks.push({ kind: 'videos', ids: [id], raws: [raw] });
    };
    for (const line of lines) {
      const p = line.parsed;
      if (p.kind === 'video') pushVideo(p.id, line.raw);
      else if (p.kind === 'playlist') {
        if (hasWorker()) tasks.push({ kind: 'playlist', id: p.id, raw: line.raw });
        else if (p.videoId) {
          report.videoOnly++;
          needsWorker = true;
          pushVideo(p.videoId, line.raw);
        } else {
          needsWorker = true;
          leftover.push(line.raw);
        }
      } else if (p.kind === 'short') report.shorts++;
      else if (p.kind === 'channel') {
        report.channelLinks++;
        leftover.push(line.raw);
      } else {
        report.invalid++;
        leftover.push(line.raw);
      }
    }

    const total = tasks.reduce((n, task) => n + (task.kind === 'videos' ? task.ids.length : 1), 0);
    this.busy = true;
    this.progress = { done: 0, total };
    this.addAbort = new AbortController();
    const signal = this.addAbort.signal;
    // The box is emptied while the links are checked; what failed comes back at the end.
    this.pasteValue = '';
    if (this.els.paste) this.els.paste.value = '';
    this.syncBusy();
    this.renderStatus();
    const tick = (n = 1) => {
      if (!this.progress) return;
      this.progress.done = Math.min(this.progress.total, this.progress.done + n);
      this.renderStatus();
    };
    const merge = (r: AddResult) => {
      report.added += r.added;
      report.duplicates += r.duplicates;
      report.overLimit += r.overLimit;
    };

    try {
      for (const task of tasks) {
        if (signal.aborted) break;
        const now = ctx.now();
        if (task.kind === 'playlist') {
          try {
            const playlist = await workerPlaylist(task.id, signal);
            const ok = playlist.videos.filter((v) => v.ok);
            report.skipped += playlist.videos.length - ok.length;
            if (!playlist.videos.length) {
              report.playlistErrors++;
              leftover.push(task.raw);
            }
            const source: UserSource = playlist.title
              ? { type: 'playlist', id: task.id, title: playlist.title, fetchedAt: now }
              : { type: 'playlist', id: task.id };
            merge(addVideos(this.draft, source, ok.map((v) => remoteToVideo(v, now))));
          } catch (err) {
            if (isAbort(err)) break;
            const code = err instanceof ResolverError ? err.code : 'service';
            if (code === 'quota') report.quotaErrors++;
            else if (code === 'network' || code === 'service') report.serviceErrors++;
            else report.playlistErrors++;
            leftover.push(task.raw);
          }
          tick();
        } else {
          const checked = await this.checkVideos(task.ids, signal, tick);
          task.ids.forEach((id) => {
            const c = checked.get(id);
            if (!c) return;
            if (c.state === 'unavailable') {
              report.skipped++;
              return;
            }
            if (c.state === 'unknown') report.unchecked++;
            merge(addVideos(this.draft, { type: 'video', id }, [c.video]));
          });
        }
        this.previewCache = null;
        // Links resolve in the background, maybe while the viewer drags a row: never re-render under the pointer.
        this.scheduleListRefresh();
      }
    } catch (err) {
      if (!isAbort(err)) {
        console.error('[builder] add failed', err);
        report.serviceErrors++;
      }
    } finally {
      this.busy = false;
      this.progress = null;
      this.addAbort = null;
    }
    if (signal.aborted) return;

    report.leftover = leftover.length;
    this.report = report;
    this.needsWorker = needsWorker;
    // Put back the lines that failed, followed by anything the viewer typed meanwhile.
    const typed = (this.els.paste?.value ?? this.pasteValue).trim();
    this.pasteValue = [...leftover, typed].filter(Boolean).join('\n');
    if (this.els.paste) this.els.paste.value = this.pasteValue;
    this.syncBusy();
    this.renderStatus();
    this.scheduleListRefresh();
  }

  /** Check video ids: Worker (titles + durations) when available, otherwise (or if it fails) oEmbed. */
  private async checkVideos(ids: string[], signal: AbortSignal, tick: (n?: number) => void): Promise<Map<string, Checked>> {
    const out = new Map<string, Checked>();
    const { lib, ctx } = this.deps;
    if (hasWorker()) {
      try {
        const found = await workerVideos(ids, signal);
        const now = ctx.now();
        for (const id of ids) {
          const v = found.get(id);
          out.set(id, v?.ok ? { state: 'ok', video: remoteToVideo(v, now) } : { state: 'unavailable' });
        }
        tick(ids.length);
        return out;
      } catch (err) {
        if (isAbort(err)) throw err;
        // Worker unreachable: oEmbed below still gets the titles.
      }
    }
    await mapLimit(
      ids,
      4,
      async (id) => {
        const state = await lib.meta.fetch(id, signal);
        if (state === 'unavailable') out.set(id, { state });
        else {
          const known = lib.knownDuration(id);
          const video: UserVideo = known ? { id, src: '', duration: known.d, durationAt: known.at } : { id, src: '' };
          out.set(id, { state, video });
        }
        tick();
      },
      signal,
    );
    return out;
  }

  // ---------- step 3: schedule ----------

  private renderSchedule(): HTMLElement {
    const d = this.draft;
    const modeName = uid('mode');
    const mode = (value: ScheduleMode, iconName: IconName, title: string, desc: string) =>
      h(
        'label',
        { class: ['builder-mode', d.mode === value && 'is-selected'] },
        h('input', {
          class: 'builder-radio',
          type: 'radio',
          name: modeName,
          value,
          checked: d.mode === value,
          dataset: { mode: value },
          on: {
            change: () => {
              d.mode = value;
              this.previewCache = null;
              this.render();
              this.deps.host.body.querySelector<HTMLInputElement>(`input[data-mode="${value}"]`)?.focus();
            },
          },
        }),
        h('span', { class: 'builder-mode__icon', attrs: { 'aria-hidden': 'true' } }, icon(iconName)),
        h('span', { class: 'builder-mode__text' }, h('strong', { text: title }), h('span', { class: 'muted', text: desc })),
      );

    const modes = h(
      'div',
      { class: 'builder-modes', attrs: { role: 'radiogroup', 'aria-label': t('builder.schedule.heading') } },
      mode('loop', 'repeat', t('builder.mode.loop'), t('builder.mode.loopDesc')),
      mode('periods', 'clock', t('builder.mode.periods'), t('builder.mode.periodsDesc')),
    );

    const body = d.mode === 'loop' ? this.renderLoopOptions() : this.renderPeriods();
    const previewId = uid('preview');
    const preview = h('div', { class: 'builder-preview__body' });
    this.els.preview = preview;

    const section = h(
      'section',
      { class: 'builder-step builder-step--schedule' },
      this.heading(t('builder.schedule.heading')),
      modes,
      body,
      h(
        'section',
        { class: 'builder-preview', attrs: { 'aria-labelledby': previewId } },
        h('h4', { class: 'builder-preview__title', id: previewId, text: t('builder.preview.heading') }),
        preview,
      ),
    );
    this.previewKey = '';
    this.updatePreview();
    return section;
  }

  private renderLoopOptions(): HTMLElement {
    const d = this.draft;
    const id = uid('program');
    const input = h('input', {
      class: 'input',
      id,
      type: 'text',
      value: d.titles.all,
      maxLength: LIMITS.programTitle,
      autocomplete: 'off',
      attrs: { placeholder: d.name.trim() || t('builder.name.placeholder') },
      on: {
        input: () => {
          d.titles.all = input.value;
          this.previewCache = null;
          this.updatePreview(true);
        },
      },
    });
    return h('div', { class: 'field' }, h('label', { class: 'field__label', attrs: { for: id }, text: t('builder.programTitle.label') }), input);
  }

  /** Display name of a source for the period table. */
  private sourceInfo(s: UserSource): { title: string; sub: string; thumb: string | undefined } {
    const key = sourceKey(s.type, s.id);
    const first = this.draft.videos.find((v) => v.src === key);
    const count = videosOfSource(this.draft, key);
    if (s.type === 'playlist') {
      return {
        title: s.title || t('builder.source.playlist'),
        sub: t('builder.list.total', count, formatTotal(videoStats(this.draft.videos.filter((v) => v.src === key)).seconds)),
        thumb: first?.id,
      };
    }
    const video = this.draft.videos.find((v) => v.id === s.id);
    return { title: video ? this.videoTitle(video).text : s.id, sub: t('builder.source.video'), thumb: s.id };
  }

  private renderPeriods(): HTMLElement {
    const d = this.draft;
    const rows = d.sources.map((s) => {
      const key = sourceKey(s.type, s.id);
      const info = this.sourceInfo(s);
      return h(
        'tr',
        null,
        h(
          'th',
          { class: 'builder-matrix__source', attrs: { scope: 'row' } },
          info.thumb
            ? h('img', { class: 'builder-matrix__thumb', attrs: { src: thumbnailUrl(info.thumb), alt: '', loading: 'lazy', width: 320, height: 180 } })
            : null,
          h('span', { class: 'builder-matrix__name' }, h('span', { class: 'builder-matrix__title', text: info.title }), h('span', { class: 'builder-matrix__sub', text: info.sub })),
        ),
        PERIODS.map((p) =>
          h(
            'td',
            { class: 'builder-matrix__cell' },
            h('input', {
              class: 'builder-check',
              type: 'checkbox',
              checked: d.periods[p.key].includes(key),
              attrs: { 'aria-label': t('builder.periods.cell', tx(p.label), info.title) },
              on: {
                change: (e) => {
                  setPeriodSource(d, p.key, key, (e.target as HTMLInputElement).checked);
                  this.previewCache = null;
                  this.updatePreview(true);
                },
              },
            }),
          ),
        ),
      );
    });

    const table = h(
      'div',
      { class: 'builder-matrix-wrap' },
      h(
        'table',
        { class: 'builder-matrix' },
        h('caption', { class: 'builder-matrix__caption', text: t('builder.periods.caption') }),
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { class: 'builder-matrix__corner', attrs: { scope: 'col' }, text: t('builder.periods.content') }),
            PERIODS.map((p) =>
              h(
                'th',
                { class: 'builder-matrix__period', attrs: { scope: 'col' } },
                h('span', { class: 'builder-matrix__emoji', attrs: { 'aria-hidden': 'true' }, text: p.emoji }),
                h('span', { class: 'builder-matrix__label', text: tx(p.label) }),
                h('span', { class: 'builder-matrix__time', text: `${p.start}–${p.end}` }),
              ),
            ),
          ),
        ),
        h('tbody', null, rows),
      ),
    );

    const titles = h(
      'fieldset',
      { class: 'builder-fieldset' },
      h('legend', { class: 'field__label', text: t('builder.periods.titles') }),
      h(
        'div',
        { class: 'builder-period-titles' },
        PERIODS.map((p) => {
          const id = uid(`title-${p.key}`);
          const input = h('input', {
            class: 'input',
            id,
            type: 'text',
            value: d.titles[p.key],
            maxLength: LIMITS.programTitle,
            autocomplete: 'off',
            attrs: { placeholder: tx(p.program) },
            on: {
              input: () => {
                d.titles[p.key] = input.value;
                this.previewCache = null;
                this.updatePreview(true);
              },
            },
          });
          return h(
            'div',
            { class: 'field' },
            h('label', { class: 'field__label', attrs: { for: id } }, h('span', { attrs: { 'aria-hidden': 'true' }, text: `${p.emoji} ` }), tx(p.label)),
            input,
          );
        }),
      ),
    );

    return h('div', { class: 'builder-periods' }, table, h('p', { class: 'field__hint', text: t('builder.periods.hint') }), titles);
  }

  private previewContent(): { channel: Channel; programs: Programs } | null {
    if (this.previewCache) return this.previewCache;
    if (!this.draft.videos.length) return null;
    const { lib, ctx } = this.deps;
    const channel = draftToChannel(this.draft, {
      id: this.draft.id ?? 'u-preview',
      number: this.draft.number ?? lib.nextNumber(),
      timezone: this.timezone,
      now: ctx.now(),
    });
    const content = toGradeContent([channel], lib.convertOptions());
    const first = content.channels[0];
    this.previewCache = first ? { channel: first, programs: content.programs } : null;
    return this.previewCache;
  }

  /** What would be on air now and the next three videos (recomputed when the episode changes). */
  private updatePreview(force = false): void {
    const host = this.els.preview;
    if (!host) return;
    const content = this.previewContent();
    const now = this.deps.ctx.now();
    const slot = content ? resolveSlot(content.channel, content.programs, now) : null;
    if (!content || !slot) {
      if (this.previewKey !== 'empty') replace(host, h('p', { class: 'muted', text: t('builder.preview.empty') }));
      this.previewKey = 'empty';
      return;
    }
    const key = `${slot.airing.programId}|${slot.episode.id}|${slot.episodeStart}`;
    if (!force && key === this.previewKey) {
      this.updateProgress(slot, now);
      return;
    }
    this.previewKey = key;
    const loc = locale();
    const range = (a: number, b: number) => `${formatClock(a, loc)}–${formatClock(b, loc)}`;
    const progress = h('span', { class: 'builder-now__bar' });
    this.els.progress = progress;
    const upcoming = this.upcoming(content, slot);

    replace(
      host,
      h(
        'div',
        { class: 'builder-now' },
        h('img', { class: 'builder-now__thumb', attrs: { src: thumbnailUrl(slot.episode.id), alt: '', width: 320, height: 180 } }),
        h(
          'div',
          { class: 'builder-now__text' },
          h('span', { class: 'badge badge--mint', text: t('builder.preview.now') }),
          h('strong', { class: 'builder-now__title', text: slot.episode.title }),
          h('span', { class: 'builder-now__meta' }, `${tx(slot.airing.program.title)} · `, h('span', { class: 'builder-time', text: range(slot.episodeStart, slot.episodeEnd) })),
          h('span', { class: 'builder-now__track', attrs: { 'aria-hidden': 'true' } }, progress),
        ),
      ),
      upcoming.length
        ? h(
            'div',
            { class: 'builder-next' },
            h('h5', { class: 'builder-next__title', text: t('builder.preview.next') }),
            h(
              'ol',
              { class: 'builder-next__list' },
              upcoming.map((u) =>
                h(
                  'li',
                  { class: 'builder-next__item' },
                  h('span', { class: 'builder-time', text: formatClock(u.episodeStart, loc) }),
                  h('span', { class: 'builder-next__name', text: u.episode.title }),
                  h('span', { class: 'builder-next__program', text: tx(u.airing.program.title) }),
                ),
              ),
            ),
          )
        : null,
      this.draft.mode === 'periods' ? this.renderDayBar(now) : null,
    );
    this.updateProgress(slot, now);
  }

  private updateProgress(slot: LiveSlot, now: number): void {
    const bar = this.els.progress;
    if (!bar) return;
    const span = Math.max(1, slot.episodeEnd - slot.episodeStart);
    const pct = Math.max(0, Math.min(100, ((now - slot.episodeStart) / span) * 100));
    bar.style.width = `${pct.toFixed(1)}%`;
  }

  private upcoming(content: { channel: Channel; programs: Programs }, from: LiveSlot, count = 3): LiveSlot[] {
    const out: LiveSlot[] = [];
    let at = from.episodeEnd;
    for (let i = 0; i < count; i++) {
      const next = resolveSlot(content.channel, content.programs, at);
      if (!next || next.episodeEnd <= at) break;
      out.push(next);
      at = next.episodeEnd;
    }
    return out;
  }

  /** The four periods of the day with what airs in each, the current one highlighted. */
  private renderDayBar(now: number): HTMLElement {
    const d = this.draft;
    const hour = zonedParts(now, this.timezone).hour;
    const fallback = d.titles.all.trim() || d.name.trim();
    return h(
      'div',
      { class: 'builder-day' },
      h('h5', { class: 'builder-next__title', text: t('builder.preview.day') }),
      h(
        'ol',
        { class: 'builder-day__bar' },
        PERIODS.map((p) => {
          const start = Number(p.start.slice(0, 2));
          const end = Number(p.end.slice(0, 2));
          const current = hour >= start && hour < end;
          const hasOwn = d.videos.some((v) => d.periods[p.key].includes(v.src));
          const title = hasOwn ? d.titles[p.key].trim() || tx(p.program) : fallback;
          return h(
            'li',
            { class: ['builder-day__seg', current && 'is-now'], attrs: { 'aria-current': current ? 'time' : null } },
            h('span', { class: 'builder-day__when' }, h('span', { attrs: { 'aria-hidden': 'true' }, text: `${p.emoji} ` }), tx(p.label)),
            h('span', { class: 'builder-day__what', text: title }),
          );
        }),
      ),
    );
  }

  private startTick(): void {
    this.stopTick();
    this.offTick = this.deps.ctx.bus.on('tick', () => this.updatePreview());
  }

  private stopTick(): void {
    this.offTick?.();
    this.offTick = null;
  }
}
