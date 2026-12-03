/**
 * Minimal i18n. Each module registers its own strings (no shared giant dictionary, no merge conflicts):
 *
 *   registerStrings({ pt: { 'epg.now': 'Agora' }, en: { 'epg.now': 'Now' } });
 *   t('epg.now')
 *
 * Values may be functions for plurals/interpolation: { 'epg.left': (m: number) => `Faltam ${m} min` }.
 * Static markup can use data-i18n="key", data-i18n-aria-label="key", data-i18n-title="key",
 * data-i18n-placeholder="key"; call applyI18n(root) after building it (main.ts re-applies on language change).
 */
import type { L10n, Lang, Text } from '../types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StringValue = string | ((...args: any[]) => string);
export type Dict = Record<string, StringValue>;

const dicts: Record<Lang, Dict> = { pt: {}, en: {} };
let current: Lang = 'pt';
const listeners = new Set<(lang: Lang) => void>();

export function registerStrings(strings: { pt: Dict; en: Dict }): void {
  Object.assign(dicts.pt, strings.pt);
  Object.assign(dicts.en, strings.en);
  if (import.meta.env?.DEV) {
    for (const k of Object.keys(strings.pt)) if (!(k in strings.en)) console.warn(`[i18n] missing en: ${k}`);
    for (const k of Object.keys(strings.en)) if (!(k in strings.pt)) console.warn(`[i18n] missing pt: ${k}`);
  }
}

export function t(key: string, ...args: unknown[]): string {
  const v = dicts[current][key] ?? dicts.pt[key];
  if (v === undefined) {
    if (import.meta.env?.DEV) console.warn(`[i18n] missing key: ${key}`);
    return key;
  }
  return typeof v === 'function' ? v(...args) : v;
}

export function getLang(): Lang {
  return current;
}

/** BCP 47 locale for Intl formatting. */
export function locale(): string {
  return current === 'pt' ? 'pt-BR' : 'en-US';
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  document.documentElement.lang = locale();
  for (const l of [...listeners]) l(lang);
}

export function onLangChange(listener: (lang: Lang) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Localized content text from the grade ({pt,en} or plain string). */
export function tx(text: Text | L10n | undefined): string {
  if (!text) return '';
  return typeof text === 'string' ? text : text[current] || text.pt || text.en;
}

const ATTRS = ['aria-label', 'title', 'placeholder'] as const;

export function applyI18n(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });
  for (const attr of ATTRS) {
    const data = `data-i18n-${attr}`;
    root.querySelectorAll<HTMLElement>(`[${data}]`).forEach((el) => {
      const key = el.getAttribute(data);
      if (key) el.setAttribute(attr, t(key));
    });
  }
}

/** Strings shared by several modules. */
registerStrings({
  pt: {
    'app.name': 'ChiquinhaTV',
    'app.tagline': 'TV ao vivo com curadoria. Sem cadastro, sem algoritmo.',
    'common.close': 'Fechar',
    'common.cancel': 'Cancelar',
    'common.save': 'Salvar',
    'common.delete': 'Excluir',
    'common.edit': 'Editar',
    'common.back': 'Voltar',
    'common.retry': 'Tentar de novo',
    'common.loading': 'Carregando…',
    'common.copied': 'Link copiado!',
    'common.live': 'Ao vivo',
    'common.now': 'Agora',
    'common.next': 'A seguir',
    'common.channel': 'Canal',
    'common.min': (n: number) => `${n} min`,
    'common.today': 'Hoje',
    'common.tomorrow': 'Amanhã',
    'lang.pt': 'Português',
    'lang.en': 'English',
    'cat.all': 'Todos',
    'cat.favorites': 'Favoritos',
  },
  en: {
    'app.name': 'ChiquinhaTV',
    'app.tagline': 'Curated live TV. No sign-up, no algorithm.',
    'common.close': 'Close',
    'common.cancel': 'Cancel',
    'common.save': 'Save',
    'common.delete': 'Delete',
    'common.edit': 'Edit',
    'common.back': 'Back',
    'common.retry': 'Try again',
    'common.loading': 'Loading…',
    'common.copied': 'Link copied!',
    'common.live': 'Live',
    'common.now': 'Now',
    'common.next': 'Up next',
    'common.channel': 'Channel',
    'common.min': (n: number) => `${n} min`,
    'common.today': 'Today',
    'common.tomorrow': 'Tomorrow',
    'lang.pt': 'Português',
    'lang.en': 'English',
    'cat.all': 'All',
    'cat.favorites': 'Favorites',
  },
});
