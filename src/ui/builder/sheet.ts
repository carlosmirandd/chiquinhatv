/**
 * One sheet for the whole builder: the manager ("Meus canais") and the wizard are views swapped inside it, so going
 * from the list to "edit" never stacks a second dialog (and a second backdrop) on top of the first.
 */
import { h, replace } from '../dom';
import { openSheet, type SheetHandle } from '../overlay';

export interface ViewHost {
  body: HTMLElement;
  setTitle(text: string): void;
  setFooter(...nodes: Node[]): void;
  /** Polite screen-reader announcement. */
  announce(text: string): void;
  /** Close the sheet; `force` skips the view's unsaved-changes check. */
  close(force?: boolean): void;
}

export interface BuilderView {
  /** (Re)build the view; also called when the interface language changes. */
  render(): void;
  /** Called when the sheet is about to close or another view replaces this one; false keeps it open. */
  canLeave?(proceed: () => void): boolean;
  /** Tear down listeners and pending requests. */
  destroy?(): void;
  /** Move focus into the view after it is shown. */
  focus?(): void;
}

export class BuilderSheet {
  private handle: SheetHandle | null = null;
  private view: BuilderView | null = null;
  private forced = false;
  private readonly body = h('div', { class: 'builder' });
  private readonly footer = h('div', { class: 'builder__footer' });
  private readonly live = h('div', { class: 'visually-hidden', attrs: { 'aria-live': 'polite', role: 'status' } });

  get isOpen(): boolean {
    return this.handle !== null;
  }

  get current(): BuilderView | null {
    return this.view;
  }

  /** Show a view, opening the sheet if needed. Returns false when the current view refused to leave. */
  show(create: (host: ViewHost) => BuilderView, opts: { force?: boolean } = {}): boolean {
    if (this.view && !opts.force && this.view.canLeave && !this.view.canLeave(() => this.show(create, { force: true }))) {
      return false;
    }
    this.view?.destroy?.();
    this.view = null;
    replace(this.body);
    replace(this.footer);

    if (!this.handle) {
      this.forced = false;
      this.handle = openSheet({
        title: '',
        wide: true,
        className: 'builder-sheet',
        body: [this.body, this.live],
        footer: this.footer,
        canClose: () => this.forced || !this.view?.canLeave || this.view.canLeave(() => this.close(true)),
        onClose: () => {
          this.view?.destroy?.();
          this.view = null;
          this.handle = null;
        },
      });
    }

    const handle = this.handle;
    const host: ViewHost = {
      body: this.body,
      setTitle: (text) => {
        const title = handle.root.querySelector('.sheet__title');
        if (title && title.textContent !== text) title.textContent = text;
      },
      setFooter: (...nodes) => {
        replace(this.footer, ...nodes);
        const wrap = this.footer.parentElement;
        if (wrap) wrap.hidden = nodes.length === 0;
      },
      announce: (text) => {
        // Clearing first makes screen readers repeat identical messages.
        this.live.textContent = '';
        requestAnimationFrame(() => (this.live.textContent = text));
      },
      close: (force) => this.close(force),
    };
    const view = create(host);
    this.view = view;
    view.render();
    handle.root.scrollTop = 0;
    requestAnimationFrame(() => view.focus?.());
    return true;
  }

  close(force = false): void {
    if (!this.handle) return;
    this.forced = force;
    this.handle.close();
    this.forced = false;
  }

  /** Re-render the current view (language changed). */
  rerender(): void {
    this.view?.render();
  }
}
