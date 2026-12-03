/**
 * Small DOM building blocks shared by the player screens and the now panel.
 * Text always goes through textContent; URLs through the sanitizers in links.ts.
 *
 * Static labels carry `data-i18n` / `data-i18n-aria-label` / `data-i18n-title` with their key, so main.ts's
 * `applyI18n()` re-translates them when the language changes; only dynamic text is updated by hand.
 */
import { t } from '../../i18n';
import { h } from '../dom';
import { icon, type IconName } from '../icons';
import { safeHttpUrl, youtubeThumbnailUrl } from './links';
import './strings';

type Part = Node | string;

/**
 * Fill "Agree to the {yt} and our {privacy}" with nodes, keeping each language's sentence order.
 * Unknown placeholders are left as typed (visible in development, never interpreted as markup).
 */
export function fillTemplate(template: string, parts: Record<string, Part>): Part[] {
  const out: Part[] = [];
  const re = /\{(\w+)\}/g;
  let last = 0;
  for (let m = re.exec(template); m; m = re.exec(template)) {
    if (m.index > last) out.push(template.slice(last, m.index));
    out.push(parts[m[1] ?? ''] ?? m[0]);
    last = re.lastIndex;
  }
  if (last < template.length) out.push(template.slice(last));
  return out;
}

/** Text read by screen readers only. */
export function srOnly(text: string, i18nKey?: string): HTMLSpanElement {
  const el = h('span', { class: 'visually-hidden', text });
  if (i18nKey) el.dataset.i18n = i18nKey;
  return el;
}

/** Span whose text is the translation of `key` (kept up to date by applyI18n). */
export function i18nText(key: string, className?: string): HTMLSpanElement {
  return h('span', { class: className, dataset: { i18n: key }, text: t(key) });
}

/**
 * External link that opens in a new tab (rel=noopener) and says so to screen readers.
 * Returns a plain <span> when the URL is not a safe http(s) URL.
 */
export function externalLink(
  href: string | null | undefined,
  content: Part | Part[],
  className?: string,
): HTMLAnchorElement | HTMLSpanElement {
  const safe = safeHttpUrl(href);
  const children = Array.isArray(content) ? content : [content];
  if (!safe) return h('span', { class: className }, ...children);
  return h(
    'a',
    { class: className, href: safe, attrs: { target: '_blank', rel: 'noopener' } },
    ...children,
    // Rebuilt by its owner on language change (no i18n key: applyI18n would drop the leading space).
    srOnly(` ${t('player.newTab')}`),
  );
}

export interface LabeledButtonOptions {
  className: string;
  iconName?: IconName;
  /** i18n key of the visible label. */
  labelKey: string;
  /** i18n key of a shorter label used on narrow layouts (CSS picks one). */
  shortKey?: string;
  /** i18n key of extra words for screen readers and the tooltip (e.g. "Canal anterior" next to "CH−"). */
  hintKey?: string;
  onClick: (e: MouseEvent) => void;
}

/** Button with an icon and a visible label. The accessible name always contains the visible text. */
export function labeledButton(opts: LabeledButtonOptions): HTMLButtonElement {
  const btn = h('button', {
    class: opts.className,
    type: 'button',
    on: { click: (e) => opts.onClick(e as MouseEvent) },
  });
  if (opts.iconName) btn.append(icon(opts.iconName));
  if (opts.shortKey) {
    // Both labels exist; CSS shows one. The long one stays readable by screen readers in every layout.
    btn.append(i18nText(opts.labelKey, 'player-lbl player-lbl--long'));
    const short = i18nText(opts.shortKey, 'player-lbl player-lbl--short');
    short.setAttribute('aria-hidden', 'true');
    btn.append(short);
  } else {
    btn.append(i18nText(opts.labelKey, 'player-lbl'));
  }
  if (opts.hintKey) {
    // The space keeps "CH−" and "Canal anterior" apart in the accessible name (whitespace is not rendered in flex).
    btn.append(' ', srOnly(t(opts.hintKey), opts.hintKey));
    btn.title = t(opts.hintKey);
    btn.setAttribute('data-i18n-title', opts.hintKey);
  }
  return btn;
}

/** Icon-only button: the label is its accessible name and its tooltip. */
export function iconButton(
  name: IconName,
  labelKey: string,
  onClick: (e: MouseEvent) => void,
  className = 'icon-btn',
): HTMLButtonElement {
  const label = t(labelKey);
  return h(
    'button',
    {
      class: className,
      type: 'button',
      attrs: {
        'aria-label': label,
        title: label,
        'data-i18n-aria-label': labelKey,
        'data-i18n-title': labelKey,
      },
      on: { click: (e) => onClick(e as MouseEvent) },
    },
    icon(name),
  );
}

/** Unaltered 16:9 YouTube thumbnail (no crop, no filter); decorative next to its title. */
export function thumbnail(videoId: string, className: string): HTMLImageElement {
  return h('img', {
    class: className,
    src: youtubeThumbnailUrl(videoId),
    alt: '',
    width: 320,
    height: 180,
    decoding: 'async',
    referrerPolicy: 'no-referrer',
  });
}

/** Toggle `hidden` only when it changes (cheap enough to call on every tick). */
export function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

/**
 * Polite live region. Repeated messages are re-announced (the text is cleared first).
 * Used for the channel banner, typed digits and the TV turning off — the panel itself is not a live region,
 * so the progress text that changes every second is never read out.
 */
export function createAnnouncer(): { el: HTMLElement; say(text: string): void } {
  const el = h('div', {
    class: 'visually-hidden',
    attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    el,
    say(text: string) {
      clearTimeout(timer);
      el.textContent = '';
      timer = setTimeout(() => (el.textContent = text), 80);
    },
  };
}
