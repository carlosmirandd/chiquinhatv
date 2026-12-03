/**
 * "Meus canais": the list of the viewer's channels with watch, edit, share, duplicate, export and delete (with undo),
 * plus importing export files and exporting everything at once.
 */
import { defaultChannelId, type AppContext } from '../../app/context';
import { resolveSlot } from '../../core/schedule';
import { ShareError } from '../../data/share';
import { duplicateChannel, LIMITS, videoStats, type UserChannel } from '../../data/userChannels';
import { t } from '../../i18n';
import { h, replace, setText } from '../dom';
import { icon, type IconName } from '../icons';
import { toast } from '../overlay';
import type { ChannelLibrary } from './library';
import { exportChannels, readImportFile, shareChannel } from './shareActions';
import type { BuilderView, ViewHost } from './sheet';
import { channelAvatar, focusEl, formatTotal, uid } from './util';

export interface ManagerDeps {
  ctx: AppContext;
  lib: ChannelLibrary;
  host: ViewHost;
  onCreate(): void;
  onEdit(channel: UserChannel): void;
  /** Tune a channel and close the builder. */
  onWatch(channel: UserChannel): void;
}

/** What a card shows as "on air", recomputed only when the current video ends. */
interface OnAir {
  el: HTMLElement;
  until: number;
}

export class Manager implements BuilderView {
  /** Card whose inline "delete?" confirmation is open. */
  private confirming: string | null = null;
  private importing = false;
  private importAbort: AbortController | null = null;
  private onAir = new Map<string, OnAir>();
  private offLib: () => void;
  private offTick: () => void;
  private offTuned: () => void;
  private createBtn: HTMLButtonElement | null = null;
  private importBtn: HTMLButtonElement | null = null;
  private readonly fileInput: HTMLInputElement;
  private readonly listHeadingId = uid('hub-list');

  constructor(private readonly deps: ManagerDeps) {
    const { ctx, lib } = deps;
    this.fileInput = h('input', {
      type: 'file',
      accept: '.json,application/json',
      hidden: true,
      attrs: { tabindex: '-1', 'aria-hidden': 'true' },
      on: { change: () => void this.importFile() },
    });
    // Another tab, the undo toast or a background refresh changed the channels: rebuild, keeping focus.
    this.offLib = lib.subscribe(() => this.refresh());
    this.offTick = ctx.bus.on('tick', ({ now }) => this.updateOnAir(now));
    this.offTuned = ctx.store.select(
      (s) => s.channelId,
      () => this.refresh(),
    );
  }

  // ---------- BuilderView ----------

  render(): void {
    const { host, lib } = this.deps;
    host.setTitle(t('builder.title.hub'));
    const channels = lib.list();
    if (this.confirming && !lib.get(this.confirming)) this.confirming = null;
    this.onAir.clear();

    replace(
      host.body,
      this.fileInput,
      channels.length ? this.renderList(channels) : this.renderEmpty(),
    );
    host.setFooter(...this.renderFooter(channels));
    this.updateOnAir(this.deps.ctx.now());
  }

  focus(): void {
    const first = this.deps.host.body.querySelector<HTMLElement>('.builder-card__watch:not(:disabled), .builder-card__edit');
    focusEl(first ?? this.createBtn);
  }

  destroy(): void {
    this.offLib();
    this.offTick();
    this.offTuned();
    this.importAbort?.abort();
  }

  // ---------- rendering ----------

  /** Re-render without losing the focused control (matched by card id + control class). */
  private refresh(): void {
    const focused = document.activeElement;
    const card = focused instanceof HTMLElement ? focused.closest<HTMLElement>('.builder-card') : null;
    const id = card?.dataset.id;
    const cls = focused instanceof HTMLElement ? [...focused.classList].find((c) => c.startsWith('builder-card__')) : undefined;
    const inFooter = focused instanceof HTMLElement && !!focused.closest('.builder__footer');
    const footerCls = inFooter ? [...(focused as HTMLElement).classList].find((c) => c.startsWith('builder-hub__')) : undefined;
    this.render();
    if (id && cls) {
      const target = this.deps.host.body.querySelector<HTMLElement>(`.builder-card[data-id="${CSS.escape(id)}"] .${cls}`);
      if (target) focusEl(target);
      else if (!this.deps.lib.get(id)) this.focus();
    } else if (footerCls) {
      focusEl(document.querySelector<HTMLElement>(`.builder__footer .${footerCls}`));
    }
  }

  private renderEmpty(): HTMLElement {
    return h(
      'div',
      { class: 'builder-hub-empty' },
      h('span', { class: 'builder-hub-empty__art', attrs: { 'aria-hidden': 'true' } }, icon('tv'), h('span', { class: 'builder-hub-empty__spark' }, icon('sparkles'))),
      h('h3', { class: 'builder-hub-empty__title', text: t('builder.hub.emptyTitle') }),
      h('p', { class: 'muted', text: t('builder.hub.emptyText') }),
      h('p', { class: 'subtle builder-hub-empty__note', text: t('builder.importLink.local') }),
    );
  }

  private renderList(channels: readonly UserChannel[]): HTMLElement {
    return h(
      'div',
      { class: 'builder-hub' },
      h('p', { class: 'muted', text: t('builder.hub.intro') }),
      h('h3', { class: 'visually-hidden', id: this.listHeadingId, text: t('builder.hub.list') }),
      h(
        'ul',
        { class: 'builder-cards', attrs: { 'aria-labelledby': this.listHeadingId } },
        [...channels].sort((a, b) => a.number - b.number).map((ch) => this.renderCard(ch)),
      ),
    );
  }

  private renderCard(ch: UserChannel): HTMLLIElement {
    const { ctx } = this.deps;
    const nameId = uid('card-name');
    const stats = videoStats(ch.videos);
    const onGrade = !!ctx.grade.channel(ch.id);
    const tuned = ctx.store.get().channelId === ch.id;
    const mode = ch.mode === 'loop' ? t('builder.mode.loopShort') : t('builder.mode.periodsShort');
    const onAir = h('span', { class: 'builder-card__onair' });
    this.onAir.set(ch.id, { el: onAir, until: 0 });

    const action = (cls: string, name: IconName, label: string, run: () => void) =>
      h('button', { class: ['icon-btn', cls], attrs: { type: 'button', 'aria-label': label, title: label }, on: { click: run } }, icon(name));

    const watch = h(
      'button',
      {
        class: 'btn btn--primary btn--sm builder-card__watch',
        attrs: { type: 'button', 'aria-label': t('builder.watchChannel', ch.name), disabled: !onGrade },
        on: { click: () => this.deps.onWatch(ch) },
      },
      icon('play'),
      t('builder.watch'),
    );

    const card = h(
      'li',
      { class: ['builder-card', tuned && 'is-tuned'], dataset: { id: ch.id }, attrs: { 'aria-labelledby': nameId } },
      h(
        'div',
        { class: 'builder-card__main' },
        channelAvatar(ch.emoji, ch.color),
        h(
          'div',
          { class: 'builder-card__text' },
          h(
            'h4',
            { class: 'builder-card__title', id: nameId },
            h('span', { class: 'builder-card__num', text: String(ch.number) }),
            h('span', { class: 'builder-card__name', text: ch.name }),
          ),
          ch.description ? h('p', { class: 'builder-card__desc', text: ch.description }) : null,
          h('p', { class: 'builder-card__meta' }, `${t('builder.card.meta', stats.videos, formatTotal(stats.seconds))} · ${mode}`),
          tuned ? h('span', { class: 'badge badge--live builder-card__tuned', text: t('builder.card.tuned') }) : onAir,
        ),
        watch,
      ),
      h(
        'div',
        { class: 'builder-card__actions', attrs: { role: 'group', 'aria-label': t('builder.card.actions', ch.name) } },
        action('builder-card__edit', 'edit', t('builder.action.edit', ch.name), () => this.deps.onEdit(ch)),
        action('builder-card__share', 'share', t('builder.action.share', ch.name), () => this.share(ch)),
        action('builder-card__duplicate', 'copy', t('builder.action.duplicate', ch.name), () => this.duplicate(ch)),
        action('builder-card__export', 'download', t('builder.action.export', ch.name), () => exportChannels([ch], ctx.now())),
        action('builder-card__delete', 'trash', t('builder.action.delete', ch.name), () => this.askDelete(ch)),
      ),
      this.confirming === ch.id ? this.renderConfirm(ch) : null,
    );
    return card;
  }

  private renderConfirm(ch: UserChannel): HTMLElement {
    const titleId = uid('confirm');
    const cancel = h('button', {
      class: 'btn btn--ghost btn--sm builder-card__cancel',
      attrs: { type: 'button' },
      text: t('common.cancel'),
      on: {
        click: () => {
          this.confirming = null;
          this.refresh();
          focusEl(this.cardControl(ch.id, 'builder-card__delete'));
        },
      },
    });
    const confirm = h(
      'button',
      { class: 'btn btn--danger btn--sm builder-card__confirm', attrs: { type: 'button' }, on: { click: () => this.remove(ch) } },
      icon('trash'),
      t('builder.delete.do'),
    );
    return h(
      'div',
      {
        class: 'builder-confirm',
        attrs: { role: 'group', 'aria-labelledby': titleId },
        on: {
          keydown: (e) => {
            if ((e as KeyboardEvent).key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            cancel.click();
          },
        },
      },
      h('div', { class: 'builder-confirm__text' }, h('strong', { id: titleId, text: t('builder.delete.confirm', ch.name) }), h('span', { class: 'subtle', text: t('builder.delete.hint') })),
      h('div', { class: 'builder-confirm__actions' }, cancel, confirm),
    );
  }

  private renderFooter(channels: readonly UserChannel[]): Node[] {
    const importBtn = h(
      'button',
      {
        class: 'btn btn--ghost builder-hub__import',
        // aria-disabled (not disabled) keeps the focus on the button while the file is imported.
        attrs: { type: 'button', 'aria-busy': this.importing ? 'true' : null, 'aria-disabled': this.importing ? 'true' : null },
        on: { click: () => !this.importing && this.fileInput.click() },
      },
      this.importing ? h('span', { class: 'spinner builder-hub__spinner', attrs: { 'aria-hidden': 'true' } }) : icon('upload'),
      this.importing ? t('builder.import.busy') : t('builder.import'),
    );
    const exportAll =
      channels.length > 1
        ? h(
            'button',
            { class: 'btn btn--ghost builder-hub__export', attrs: { type: 'button' }, on: { click: () => exportChannels(channels, this.deps.ctx.now()) } },
            icon('download'),
            t('builder.exportAll'),
          )
        : null;
    const create = h(
      'button',
      { class: 'btn btn--primary builder-hub__create', attrs: { type: 'button' }, on: { click: () => this.create() } },
      icon('plus'),
      t('builder.create'),
    );
    this.importBtn = importBtn;
    this.createBtn = create;
    return [h('div', { class: 'builder__footer-start' }, importBtn, exportAll), h('div', { class: 'builder__footer-end' }, create)];
  }

  /** "No ar: …" under each card; only rebuilt when the video on air changes. */
  private updateOnAir(now: number): void {
    const { ctx } = this.deps;
    for (const [id, entry] of this.onAir) {
      if (now < entry.until) continue;
      const channel = ctx.grade.channel(id);
      const slot = channel ? resolveSlot(channel, ctx.grade.programs(), now, ctx.failed.asSet()) : null;
      entry.until = slot ? slot.episodeEnd : now + 60_000;
      setText(entry.el, slot ? t('builder.card.onAir', slot.episode.live ? `${slot.episode.title} · ${t('common.live')}` : slot.episode.title) : '');
      entry.el.hidden = !slot;
    }
  }

  private cardControl(id: string, cls: string): HTMLElement | null {
    return this.deps.host.body.querySelector<HTMLElement>(`.builder-card[data-id="${CSS.escape(id)}"] .${cls}`);
  }

  // ---------- actions ----------

  private create(): void {
    if (this.deps.lib.isFull()) {
      toast(t('builder.limitChannels', LIMITS.channels), { icon: 'alert' });
      return;
    }
    this.deps.onCreate();
  }

  private share(ch: UserChannel): void {
    void shareChannel(ch, () => exportChannels([ch], this.deps.ctx.now()));
  }

  private duplicate(ch: UserChannel): void {
    const { lib, ctx, host } = this.deps;
    if (lib.isFull()) {
      toast(t('builder.limitChannels', LIMITS.channels), { icon: 'alert' });
      return;
    }
    const copy = lib.save(
      duplicateChannel(ch, { id: lib.freshId(), number: lib.nextNumber(), name: t('builder.copyName', ch.name), now: ctx.now() }),
    );
    const message = t('builder.duplicated', copy.number);
    toast(message, { icon: 'check' });
    host.announce(message);
    focusEl(this.cardControl(copy.id, 'builder-card__edit'));
  }

  private askDelete(ch: UserChannel): void {
    this.confirming = ch.id;
    this.refresh();
    focusEl(this.cardControl(ch.id, 'builder-card__cancel'));
  }

  private remove(ch: UserChannel): void {
    const { lib, ctx, host } = this.deps;
    // Never leave the TV tuned to a channel that no longer exists.
    const s = ctx.store.get();
    if (s.channelId === ch.id) {
      const prev = s.previousChannelId && s.previousChannelId !== ch.id ? ctx.grade.channel(s.previousChannelId) : undefined;
      const fallback = prev && ctx.canTune(prev) ? prev.id : defaultChannelId(ctx);
      const target = fallback !== ch.id ? fallback : ctx.grade.channels().find((c) => c.id !== ch.id && ctx.canTune(c))?.id;
      if (target) ctx.tune(target);
    }
    // Focus moves to the next card (or the previous one, or "create") before the list is rebuilt.
    const ids = [...lib.list()].sort((a, b) => a.number - b.number).map((c) => c.id);
    const index = ids.indexOf(ch.id);
    const neighbour = ids[index + 1] ?? ids[index - 1];

    this.confirming = null;
    const removed = lib.remove(ch.id);
    if (!removed) return;
    const message = t('builder.deleted', ch.number);
    host.announce(message);
    toast(message, {
      icon: 'trash',
      action: {
        label: t('builder.undo'),
        run: () => {
          // A channel created or duplicated meanwhile may have filled the list again: then nothing comes back.
          const back = lib.restore(removed);
          if (!back) {
            toast(t('builder.limitChannels', LIMITS.channels), { icon: 'alert' });
            return;
          }
          toast(t('builder.restored', back.number), { icon: 'check' });
        },
      },
    });
    focusEl((neighbour && this.cardControl(neighbour, 'builder-card__edit')) || this.createBtn);
  }

  private async importFile(): Promise<void> {
    const file = this.fileInput.files?.[0];
    this.fileInput.value = '';
    if (!file || this.importing) return;
    const { lib, host } = this.deps;
    this.importing = true;
    this.importAbort = new AbortController();
    const signal = this.importAbort.signal;
    this.refresh();
    let imported = 0;
    let empty = 0;
    let skipped = 0;
    let full = false;
    try {
      const shared = await readImportFile(file);
      for (const item of shared) {
        if (signal.aborted) return;
        if (lib.isFull()) {
          full = true;
          break;
        }
        // A channel that already exists here (same id) comes in as a copy, never overwriting the local one.
        const prepared = await lib.prepareShared(item, {}, signal);
        if (!prepared.channel.videos.length) {
          empty++;
          continue;
        }
        lib.save(prepared.channel);
        imported++;
        skipped += prepared.skipped;
      }
    } catch (err) {
      if (signal.aborted) return;
      const code = err instanceof ShareError ? err.code : 'invalid';
      toast(code === 'too-big' ? t('builder.import.fileTooBig') : t('builder.import.fileInvalid'), { icon: 'alert' });
      return;
    } finally {
      this.importing = false;
      this.importAbort = null;
      if (!signal.aborted) this.refresh();
    }
    if (imported) {
      const message = t('builder.import.fileDone', imported);
      toast(message, { icon: 'check' });
      host.announce(message);
      void lib.fillTitles();
    } else if (empty) toast(t('builder.import.noneAvailable'), { icon: 'alert' });
    if (skipped) toast(t('builder.result.skipped', skipped), { icon: 'info' });
    if (full) toast(t('builder.limitChannels', LIMITS.channels), { icon: 'alert' });
    if (this.importBtn?.isConnected) focusEl(this.importBtn);
  }
}
