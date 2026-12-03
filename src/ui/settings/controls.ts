/**
 * Preference controls shared by the settings sheet and the header menu.
 *
 * Static text is bound with data-i18n attributes: on a language change main.ts calls applyI18n(), which relabels the
 * elements in place, so focus and element identity survive (switching the language from inside a sheet keeps the
 * focus on the button that was pressed).
 */
import './controls.css';
import { registerStrings, t } from '../../i18n';
import type { ThemePref } from '../../state/store';
import type { Lang } from '../../types';
import { h, setAttr } from '../dom';
import { icon, type IconName } from '../icons';

registerStrings({
  pt: {
    'prefs.language': 'Idioma',
    'prefs.theme': 'Tema',
    'prefs.theme.auto': 'Automático',
    'prefs.theme.autoHint': 'Segue o tema claro ou escuro do aparelho',
    'prefs.theme.light': 'Claro',
    'prefs.theme.dark': 'Escuro',
  },
  en: {
    'prefs.language': 'Language',
    'prefs.theme': 'Theme',
    'prefs.theme.auto': 'Automatic',
    'prefs.theme.autoHint': "Follows your device's light or dark theme",
    'prefs.theme.light': 'Light',
    'prefs.theme.dark': 'Dark',
  },
});

export interface Choice<T extends string> {
  value: T;
  /** i18n key of the visible text (or a literal `text` that is the same in every language). */
  key?: string;
  text?: string;
  /** i18n key of the tooltip. */
  titleKey?: string;
  /** Language of the visible text (e.g. "PT"), for screen readers. */
  lang?: string;
}

export interface SegmentedControl<T extends string> {
  el: HTMLElement;
  /** Reflect a value chosen elsewhere (another control, a keyboard shortcut…). */
  set(value: T): void;
}

/** A row of mutually exclusive buttons (aria-pressed), styled with the shared `.segmented` component. */
export function segmented<T extends string>(opts: {
  /** i18n key of the group's accessible name. */
  labelKey: string;
  choices: Choice<T>[];
  value: T;
  onChange(value: T): void;
  className?: string;
}): SegmentedControl<T> {
  const buttons = opts.choices.map((choice) => {
    const dataset: Record<string, string> = { value: choice.value };
    if (choice.key) dataset.i18n = choice.key;
    if (choice.titleKey) dataset.i18nTitle = choice.titleKey;
    return h('button', {
      type: 'button',
      text: choice.key ? t(choice.key) : (choice.text ?? choice.value),
      dataset,
      attrs: { lang: choice.lang, title: choice.titleKey ? t(choice.titleKey) : undefined },
      on: {
        click: () => {
          control.set(choice.value);
          opts.onChange(choice.value);
        },
      },
    });
  });
  const el = h(
    'div',
    {
      class: ['segmented', opts.className],
      attrs: { role: 'group', 'aria-label': t(opts.labelKey), 'data-i18n-aria-label': opts.labelKey },
    },
    buttons,
  );
  const control: SegmentedControl<T> = {
    el,
    set(value) {
      for (const b of buttons) setAttr(b, 'aria-pressed', String(b.dataset.value === value));
    },
  };
  control.set(opts.value);
  return control;
}

/** Language choice: "PT" / "EN" with the full language name as tooltip. */
export function languageControl(value: Lang, onChange: (lang: Lang) => void, className?: string): SegmentedControl<Lang> {
  return segmented<Lang>({
    labelKey: 'prefs.language',
    className,
    value,
    onChange,
    choices: [
      { value: 'pt', text: 'PT', titleKey: 'lang.pt', lang: 'pt-BR' },
      { value: 'en', text: 'EN', titleKey: 'lang.en', lang: 'en' },
    ],
  });
}

/** Theme choice: automatic (follows the system) / light / dark. */
export function themeControl(value: ThemePref, onChange: (theme: ThemePref) => void, className?: string): SegmentedControl<ThemePref> {
  return segmented<ThemePref>({
    labelKey: 'prefs.theme',
    className,
    value,
    onChange,
    choices: [
      { value: 'auto', key: 'prefs.theme.auto', titleKey: 'prefs.theme.autoHint' },
      { value: 'light', key: 'prefs.theme.light' },
      { value: 'dark', key: 'prefs.theme.dark' },
    ],
  });
}

/** Text bound to an i18n key (relabelled in place by applyI18n). */
export function i18nText(tag: 'span' | 'strong' | 'p' | 'h3' | 'small', key: string, className?: string): HTMLElement {
  return h(tag, { class: className, text: t(key), dataset: { i18n: key } });
}

/** Round tinted icon used at the start of list rows. */
export function rowIcon(name: IconName, tone: 'neutral' | 'brand' | 'mint' | 'danger' = 'neutral'): HTMLElement {
  return h('span', { class: ['prefs-icon', `prefs-icon--${tone}`], attrs: { 'aria-hidden': 'true' } }, icon(name));
}
