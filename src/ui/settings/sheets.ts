/**
 * The settings, about and privacy sheets (and the "erase my data" confirmation).
 *
 * Everything is built with h() and bound to i18n keys (data-i18n), so switching the language from inside the
 * settings sheet relabels it in place. Preference controls stay in sync with the store while a sheet is open
 * (e.g. TV mode toggled with a remote key).
 *
 * Kids mode has no outbound links: the privacy sheet names the policies in plain text and shows their links only after
 * the parental gate, and the settings' privacy row opens that sheet instead of leaving for the policy page.
 */
import type { AppContext } from '../../app/context';
import { appUrl } from '../../app/paths';
import { CONFIG } from '../../config';
import { getLang, t } from '../../i18n';
import type { AppEvents } from '../../state/events';
import { h } from '../dom';
import { icon, type IconName } from '../icons';
import { openGate } from '../kids/gate';
import { openSheet, type SheetHandle } from '../overlay';
import { i18nText, languageControl, rowIcon, themeControl } from './controls';
import { appVersion } from './data';
import { eraseAndReload } from './erase';
import { policyDocs, privacyAccess, type PolicyDoc } from './policyLinks';

export type Installable = AppEvents['pwa:installable'];
type SheetName = AppEvents['ui:open']['sheet'];
type Tone = 'neutral' | 'brand' | 'mint' | 'danger';

export interface SheetDeps {
  ctx: AppContext;
  /** Latest `pwa:installable` payload. */
  installable(): Installable;
}

interface RowText {
  labelKey: string;
  hintKey?: string;
}

let uid = 0;
const nextId = (prefix: string) => `${prefix}-${++uid}`;

// ---------------------------------------------------------------------------------------------------------------
// Settings

export function openSettingsSheet(deps: SheetDeps, onClose: () => void): SheetHandle {
  const { ctx } = deps;
  const { store, bus } = ctx;
  const s = store.get();
  const kids = s.kids;
  const open = (sheet: SheetName) => () => bus.emit('ui:open', { sheet });

  const lang = languageControl(s.lang, (value) => store.set({ lang: value }));
  const theme = themeControl(s.theme, (value) => store.set({ theme: value }));
  const captions = switchRow('cc', 'neutral', { labelKey: 'settings.captions', hintKey: 'settings.captionsHint' }, s.captions, (on) =>
    store.set({ captions: on }),
  );
  const tvMode = switchRow('tv', 'neutral', { labelKey: 'settings.tvMode', hintKey: 'settings.tvModeHint' }, s.tvMode, (on) =>
    store.set({ tvMode: on }),
  );
  const calm = switchRow('leaf', 'mint', { labelKey: 'settings.calmOnly', hintKey: 'settings.calmOnlyHint' }, s.calmOnly, (on) =>
    store.set({ calmOnly: on }),
  );
  // WCAG 2.1.4: letters, digits and "?" can be turned off (speech input, tremor). Harmless, so kids mode keeps it.
  const singleKeys = switchRow(
    'keyboard',
    'neutral',
    { labelKey: 'settings.singleKeys', hintKey: 'settings.singleKeysHint' },
    s.singleKeyShortcuts,
    (on) => store.set({ singleKeyShortcuts: on }),
  );

  let install = installRow(deps);

  // Kids mode keeps the options that could unlock or wipe things (data, filters, installs) for grown-ups.
  const body = h(
    'div',
    { class: 'settings' },
    kids ? h('p', { class: 'settings__note' }, icon('lock'), i18nText('span', 'settings.kidsNote')) : null,
    group(
      'settings.group.look',
      controlRow('globe', { labelKey: 'prefs.language' }, lang.el),
      controlRow('contrast', { labelKey: 'prefs.theme' }, theme.el),
    ),
    group('settings.group.watch', captions.el, tvMode.el, kids ? null : calm.el),
    group(
      'settings.group.family',
      actionRow('smile', 'mint', { labelKey: 'settings.kids', hintKey: 'settings.kidsHint' }, open('kids-settings')),
    ),
    group(
      'settings.group.app',
      kids ? null : actionRow('keyboard', 'neutral', { labelKey: 'settings.shortcuts', hintKey: 'settings.shortcutsHint' }, open('shortcuts')),
      singleKeys.el,
      kids ? null : install,
    ),
    group(
      'settings.group.data',
      // Kids mode: the summary sheet (its links are behind the parental gate), never the policy page itself.
      kids
        ? actionRow('lock', 'neutral', { labelKey: 'settings.privacy', hintKey: 'settings.privacyHint' }, open('privacy'))
        : linkRow('lock', 'neutral', { labelKey: 'settings.privacy', hintKey: 'settings.privacyHint' }, privacyPageUrl()),
      kids
        ? null
        : actionRow('trash', 'danger', { labelKey: 'settings.erase', hintKey: 'settings.eraseHint' }, confirmErase, { danger: true }),
    ),
    group(
      'settings.group.about',
      actionRow('info', 'brand', { labelKey: 'settings.about', hintKey: 'settings.aboutHint' }, open('about')),
      valueRow('sparkles', 'settings.versionLabel', appVersion()),
    ),
  );

  const unsubscribe = [
    store.subscribe((state) => {
      lang.set(state.lang);
      theme.set(state.theme);
      captions.set(state.captions);
      tvMode.set(state.tvMode);
      calm.set(state.calmOnly);
      singleKeys.set(state.singleKeyShortcuts);
    }),
    bus.on('pwa:installable', () => {
      const next = installRow(deps);
      install.replaceWith(next);
      install = next;
    }),
  ];

  const handle = openSheet({
    title: t('settings.title'),
    body,
    className: 'settings-sheet',
    onClose() {
      for (const off of unsubscribe) off();
      onClose();
    },
  });
  bindSheetChrome(handle, 'settings.title');
  return handle;
}

/** "Instalar app" when the browser offers it, the Safari recipe on iOS, a note when already installed. */
function installRow(deps: SheetDeps): HTMLElement {
  const installable = deps.installable();
  if (installable) {
    return actionRow('download', 'brand', { labelKey: 'settings.install', hintKey: 'settings.installHint' }, () => void installable.install());
  }
  if (isStandalone()) return infoRow('check', 'mint', { labelKey: 'settings.installed', hintKey: 'settings.installedHint' });
  if (isIos()) return infoRow('share', 'neutral', { labelKey: 'settings.installIos', hintKey: 'settings.installIosHint' });
  // Nothing to offer (e.g. a browser without install support): an invisible placeholder keeps the slot.
  return h('div', { class: 'settings__row', hidden: true });
}

function isStandalone(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
}

function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

// ---------------------------------------------------------------------------------------------------------------
// Erase my data (the wipe itself, and the other open windows: erase.ts)

function confirmErase(): void {
  const textId = nextId('erase-text');
  const cancel = h('button', { class: 'btn btn--ghost', type: 'button', text: t('common.cancel'), on: { click: () => handle.close() } });
  const confirm: HTMLButtonElement = h(
    'button',
    {
      class: 'btn btn--danger',
      type: 'button',
      on: {
        click: () => {
          confirm.disabled = true;
          cancel.disabled = true;
          eraseAndReload();
        },
      },
    },
    icon('trash'),
    h('span', { text: t('settings.eraseConfirm') }),
  );
  const handle = openSheet({
    title: t('settings.eraseTitle'),
    className: 'settings-confirm',
    body: [
      h('p', { id: textId, class: 'settings-confirm__text', text: t('settings.eraseBody') }),
      h('p', { class: 'settings-confirm__warning' }, icon('alert'), h('strong', { text: t('settings.eraseWarning') })),
    ],
    footer: [cancel, confirm],
    // The safe choice has the focus.
    initialFocus: cancel,
  });
  handle.root.setAttribute('role', 'alertdialog');
  handle.root.setAttribute('aria-describedby', textId);
}

// ---------------------------------------------------------------------------------------------------------------
// About

export function openAboutSheet(ctx: AppContext, onClose: () => void): SheetHandle {
  const kids = ctx.store.get().kids;

  const hero = h(
    'div',
    { class: 'about__hero' },
    h('img', { class: 'about__logo', src: appUrl('icons/logo.svg'), alt: '', width: 76, height: 76, attrs: { decoding: 'async' } }),
    h(
      'div',
      { class: 'about__hero-text' },
      h('p', { class: 'about__name', attrs: { 'aria-hidden': 'true' } }, 'Chiquinha', h('span', { text: 'TV' })),
      i18nText('p', 'app.tagline', 'about__tagline'),
    ),
  );

  const pills = h(
    'ul',
    { class: 'about__pills', attrs: { role: 'list' } },
    ['about.noSignup', 'about.noAlgorithm', 'about.noTracking'].map((key) => h('li', { class: 'about__pill' }, icon('check'), i18nText('span', key))),
  );

  const steps = h(
    'ol',
    { class: 'about__steps' },
    (
      [
        ['about.step1Title', 'about.step1'],
        ['about.step2Title', 'about.step2'],
        ['about.step3Title', 'about.step3'],
      ] as const
    ).map(([title, text]) => h('li', { class: 'about__step' }, h('div', null, i18nText('strong', title, 'about__step-title'), i18nText('p', text, 'about__step-text')))),
  );

  const body: HTMLElement[] = [
    hero,
    i18nText('p', 'about.lead', 'about__lead'),
    pills,
    h('p', { class: 'about__note' }, icon('radio'), i18nText('span', 'about.liveOnly')),
    section('about.howTitle', steps),
    section('about.creditsTitle', i18nText('p', 'about.credits'), i18nText('p', 'about.independent', 'about__muted')),
  ];
  // No outbound links for children in kids mode.
  if (!kids) {
    body.push(
      section(
        'about.openSourceTitle',
        i18nText('p', 'about.openSource'),
        h('div', { class: 'about__actions' }, externalLink(CONFIG.repoUrl, 'github', 'about.repo', 'btn btn--outline btn--sm')),
      ),
    );
  }
  body.push(
    h(
      'p',
      { class: 'about__made' },
      icon('heart'),
      i18nText('span', 'about.madeIn'),
      h('span', { class: 'about__version', text: `· v${appVersion()}` }),
    ),
  );

  const privacy = h(
    'button',
    { class: 'btn btn--ghost', type: 'button', on: { click: () => ctx.bus.emit('ui:open', { sheet: 'privacy' }) } },
    icon('lock'),
    i18nText('span', 'footer.privacy'),
  );

  const handle = openSheet({ title: t('about.title'), body, footer: privacy, className: 'about-sheet', onClose });
  bindSheetChrome(handle, 'about.title');
  return handle;
}

// ---------------------------------------------------------------------------------------------------------------
// Privacy

export function openPrivacySheet(ctx: AppContext, onClose: () => void): SheetHandle {
  const kids = ctx.store.get().kids;
  const points = ['privacy.noAccount', 'privacy.noTracking', 'privacy.local', 'privacy.kids', 'privacy.youtube'];

  const body: HTMLElement[] = [
    i18nText('p', 'privacy.lead', 'privacy__lead'),
    h(
      'ul',
      { class: 'privacy__list', attrs: { role: 'list' } },
      points.map((key) => h('li', { class: 'privacy__item' }, icon('check'), i18nText('span', key))),
    ),
    privacyAccess(kids) === 'direct' ? policyLinks(policyDocs(privacyPageUrl())) : gatedPolicies(ctx),
  ];
  if (!kids) {
    body.push(
      h(
        'div',
        { class: 'privacy__erase' },
        h('button', { class: 'btn btn--danger btn--sm', type: 'button', on: { click: confirmErase } }, icon('trash'), i18nText('span', 'settings.erase')),
      ),
    );
  }

  const handle = openSheet({ title: t('privacy.title'), body, className: 'privacy-sheet', onClose });
  bindSheetChrome(handle, 'privacy.title');
  return handle;
}

/** The policy documents as buttons: the first (our full policy) stands out. */
function policyLinks(docs: PolicyDoc[], label: 'name' | 'link' = 'link'): HTMLElement {
  return h(
    'div',
    { class: 'privacy__links' },
    docs.map((doc, i) => {
      const key = label === 'name' ? doc.nameKey : doc.linkKey;
      const className = i === 0 ? 'btn btn--primary' : 'btn btn--outline';
      return doc.newTab
        ? externalLink(doc.href, i === 0 ? 'lock' : 'external', key, className)
        : h('a', { class: className, href: doc.href }, icon('lock'), i18nText('span', key));
    }),
  );
}

/**
 * Kids mode: the documents named in plain text, and a "for grown-ups" button. Past the parental gate, the gate's sheet
 * shows the real links (new tab, so the kids app stays where it is).
 */
function gatedPolicies(ctx: AppContext): HTMLElement {
  const docs = policyDocs(privacyPageUrl(), { kids: true });
  const open = h(
    'button',
    {
      class: 'btn btn--outline',
      type: 'button',
      attrs: { 'aria-haspopup': 'dialog' },
      on: {
        click: () =>
          openGate(ctx, (flow) => {
            const links = policyLinks(docs, 'name');
            flow.show(t('privacy.adultTitle'), h('div', { class: 'privacy-adult' }, i18nText('p', 'privacy.adultLead', 'privacy__lead'), links));
          }),
      },
    },
    icon('lock'),
    i18nText('span', 'privacy.openForAdults'),
  );
  return h(
    'div',
    { class: 'privacy__docs' },
    i18nText('p', 'privacy.kidsDocs', 'privacy__lead'),
    h(
      'ul',
      { class: 'privacy__list', attrs: { role: 'list' } },
      docs.map((doc) => h('li', { class: 'privacy__item' }, icon('lock'), i18nText('span', doc.nameKey))),
    ),
    h('div', { class: 'privacy__links' }, open),
  );
}

/** The standalone policy page (bilingual; English readers land on its English half). */
export function privacyPageUrl(): string {
  return appUrl('privacidade.html') + (getLang() === 'en' ? '#en' : '');
}

// ---------------------------------------------------------------------------------------------------------------
// Building blocks

/** Let applyI18n() relabel the sheet's own title and close button on a language change. */
function bindSheetChrome(handle: SheetHandle, titleKey: string): void {
  const title = handle.root.querySelector<HTMLElement>('.sheet__title');
  if (title) title.dataset.i18n = titleKey;
  handle.root.querySelector('.sheet__header .icon-btn')?.setAttribute('data-i18n-aria-label', 'common.close');
}

function group(titleKey: string, ...rows: (HTMLElement | null)[]): HTMLElement {
  const id = nextId('settings-group');
  return h(
    'section',
    { class: 'settings__group', attrs: { 'aria-labelledby': id } },
    h('h3', { class: 'settings__group-title', id, text: t(titleKey), dataset: { i18n: titleKey } }),
    h('div', { class: 'settings__list' }, rows),
  );
}

function section(titleKey: string, ...content: HTMLElement[]): HTMLElement {
  return h('section', { class: 'about__section' }, i18nText('h3', titleKey, 'about__heading'), content);
}

function rowText(text: RowText, ids?: { label: string; hint: string }): HTMLElement {
  return h(
    'span',
    { class: 'settings__text' },
    h('span', { class: 'settings__label', id: ids?.label, text: t(text.labelKey), dataset: { i18n: text.labelKey } }),
    text.hintKey ? h('span', { class: 'settings__hint', id: ids?.hint, text: t(text.hintKey), dataset: { i18n: text.hintKey } }) : null,
  );
}

/** Label/hint ids, so controls get a short name (the label) and a description (the hint). */
function textIds(): { label: string; hint: string } {
  return { label: nextId('settings-label'), hint: nextId('settings-hint') };
}

function controlRow(name: IconName, text: RowText, control: HTMLElement): HTMLElement {
  return h('div', { class: 'settings__row settings__row--control' }, rowIcon(name), rowText(text), h('div', { class: 'settings__control' }, control));
}

/** An on/off preference. The whole row is the switch's label. */
function switchRow(
  name: IconName,
  tone: Tone,
  text: RowText,
  checked: boolean,
  onChange: (on: boolean) => void,
): { el: HTMLElement; set(on: boolean): void } {
  const ids = textIds();
  const input: HTMLInputElement = h('input', {
    type: 'checkbox',
    checked,
    attrs: { role: 'switch', 'aria-labelledby': ids.label, 'aria-describedby': text.hintKey ? ids.hint : undefined },
    on: { change: () => onChange(input.checked) },
  });
  const el = h(
    'label',
    { class: 'settings__row settings__row--switch' },
    rowIcon(name, tone),
    rowText(text, ids),
    h('span', { class: 'switch' }, input, h('span', { attrs: { 'aria-hidden': 'true' } })),
  );
  return {
    el,
    set(on) {
      if (input.checked !== on) input.checked = on;
    },
  };
}

function actionRow(name: IconName, tone: Tone, text: RowText, onClick: () => void, opts: { danger?: boolean } = {}): HTMLButtonElement {
  const ids = textIds();
  return h(
    'button',
    {
      class: ['settings__row', 'settings__row--action', opts.danger && 'settings__row--danger'],
      type: 'button',
      attrs: { 'aria-labelledby': ids.label, 'aria-describedby': text.hintKey ? ids.hint : undefined, 'aria-haspopup': 'dialog' },
      on: { click: onClick },
    },
    rowIcon(name, tone),
    rowText(text, ids),
    icon('chevronRight'),
  );
}

function linkRow(name: IconName, tone: Tone, text: RowText, href: string): HTMLAnchorElement {
  const ids = textIds();
  return h(
    'a',
    {
      class: 'settings__row settings__row--action',
      href,
      attrs: { 'aria-labelledby': ids.label, 'aria-describedby': text.hintKey ? ids.hint : undefined },
    },
    rowIcon(name, tone),
    rowText(text, ids),
    icon('chevronRight'),
  );
}

function infoRow(name: IconName, tone: Tone, text: RowText): HTMLElement {
  return h('div', { class: 'settings__row' }, rowIcon(name, tone), rowText(text));
}

function valueRow(name: IconName, labelKey: string, value: string): HTMLElement {
  return h(
    'div',
    { class: 'settings__row' },
    rowIcon(name),
    rowText({ labelKey }),
    h('span', { class: 'settings__value', text: value }),
  );
}

/** A link that leaves the app: new tab, no referrer, and says so to screen readers. */
export function externalLink(href: string, name: IconName, key: string, className: string): HTMLAnchorElement {
  return h(
    'a',
    { class: className, href, target: '_blank', rel: 'noopener noreferrer' },
    icon(name),
    i18nText('span', key),
    ' ',
    h('span', { class: 'visually-hidden', text: t('footer.newTab'), dataset: { i18n: 'footer.newTab' } }),
  );
}
