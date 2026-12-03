/**
 * Tiny DOM helpers. No framework: modules build elements with `h()` and update them in place.
 * Text is always set with textContent (never innerHTML) so data from YouTube or share links cannot inject markup.
 */

type Child = Node | string | number | null | undefined | false;
type Listener = (event: Event) => void;

export interface Props {
  class?: string | (string | false | null | undefined)[];
  id?: string;
  text?: string;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  dataset?: Record<string, string | number>;
  style?: Partial<Record<string, string>>;
  on?: Record<string, Listener>;
  [key: string]: unknown;
}

const PROP_KEYS = new Set(['class', 'id', 'text', 'attrs', 'dataset', 'style', 'on']);

/** Create an element: h('button', { class: 'btn', on: { click } }, icon('play'), 'Play') */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) applyProps(el, props);
  append(el, ...children);
  return el;
}

export function applyProps(el: HTMLElement, props: Props): void {
  if (props.class) {
    el.className = Array.isArray(props.class) ? props.class.filter(Boolean).join(' ') : props.class;
  }
  if (props.id) el.id = props.id;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.attrs) {
    for (const [k, v] of Object.entries(props.attrs)) {
      if (v === false || v === null || v === undefined) el.removeAttribute(k);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  if (props.dataset) for (const [k, v] of Object.entries(props.dataset)) el.dataset[k] = String(v);
  if (props.style) for (const [k, v] of Object.entries(props.style)) if (v !== undefined) el.style.setProperty(k, v);
  if (props.on) for (const [k, fn] of Object.entries(props.on)) el.addEventListener(k, fn);
  // Any other key is assigned as a DOM property (e.g. type, value, disabled, tabIndex, href).
  for (const [k, v] of Object.entries(props)) {
    if (PROP_KEYS.has(k) || v === undefined) continue;
    (el as unknown as Record<string, unknown>)[k] = v;
  }
}

export function append(parent: Node, ...children: (Child | Child[])[]): void {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    parent.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

/** Replace all children. */
export function replace(parent: Element, ...children: (Child | Child[])[]): void {
  parent.replaceChildren();
  append(parent, ...children);
}

export function $<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  return el;
}

export function $$<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] {
  return [...root.querySelectorAll<T>(selector)];
}

/** Set text only when it changed (avoids layout work on every tick). */
export function setText(el: Element, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

export function setAttr(el: Element, name: string, value: string | null): void {
  if (value === null) el.removeAttribute(name);
  else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/** True when the user is typing in a field (keyboard shortcuts must not fire). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'range', 'submit'].includes(type);
  }
  return false;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
