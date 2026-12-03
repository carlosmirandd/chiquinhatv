/**
 * Small UI helpers shared by the builder views.
 */
import { t } from '../../i18n';
import { h } from '../dom';

let counter = 0;

/** Unique DOM id (labels, aria-describedby). */
export function uid(prefix: string): string {
  counter += 1;
  return `builder-${prefix}-${counter}`;
}

/** "45 min", "2 h 14 min" */
export function formatTotal(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return t('builder.minutes', minutes);
  return t('builder.hours', Math.floor(minutes / 60), minutes % 60);
}

/** The channel "logo": its emoji on its pastel color. */
export function channelAvatar(emoji: string, color: string, size: 'md' | 'lg' = 'md'): HTMLSpanElement {
  const el = h('span', { class: ['builder-avatar', size === 'lg' && 'builder-avatar--lg'], attrs: { 'aria-hidden': 'true' }, text: emoji });
  el.style.setProperty('--ch-color', color);
  return el;
}

/** Focus an element and keep it in view without jumping the page. */
export function focusEl(el: HTMLElement | null | undefined): void {
  el?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: 'nearest' });
}
