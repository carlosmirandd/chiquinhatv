/**
 * Settings module: renders the site footer and owns three app-level sheets, opened through the bus:
 *   bus.emit('ui:open', { sheet: 'settings' | 'about' | 'privacy' })
 * It also remembers the latest `pwa:installable` payload, so the settings sheet can offer "Instalar app", applies the
 * single-key shortcuts preference to the key handling (tv/keys.ts), and follows an "Apagar meus dados" made in
 * another open window of the app (erase.ts).
 */
import './settings.css';
import './strings';
import type { AppContext } from '../../app/context';
import { onLangChange } from '../../i18n';
import type { SheetHandle } from '../overlay';
import { setSingleCharacterShortcuts, singleCharacterShortcutsWanted } from '../tv/keys';
import { followEraseElsewhere } from './erase';
import { renderFooter, type FooterActions } from './footer';
import { openAboutSheet, openPrivacySheet, openSettingsSheet, type Installable, type SheetDeps } from './sheets';

type OwnSheet = 'settings' | 'about' | 'privacy';

export function mountSettings(footer: HTMLElement, ctx: AppContext): void {
  const { bus, store } = ctx;

  // Another window erased the app's data: stop writing and reload fresh (it must not write the old data back).
  followEraseElsewhere();

  // Letters, digits and "?" as shortcuts: the viewer's choice (WCAG 2.1.4), always on in TV mode (remote digits).
  store.select(
    (s) => singleCharacterShortcutsWanted(s),
    (on) => setSingleCharacterShortcuts(on),
    { immediate: true },
  );

  let installable: Installable = null;
  bus.on('pwa:installable', (payload) => (installable = payload));
  const deps: SheetDeps = { ctx, installable: () => installable };

  // One instance of each sheet at a time (a repeated shortcut or double click does not stack copies).
  const open = new Map<OwnSheet, SheetHandle>();
  const show = (name: OwnSheet) => {
    if (open.has(name)) return;
    const closed = () => open.delete(name);
    const handle =
      name === 'settings' ? openSettingsSheet(deps, closed) : name === 'about' ? openAboutSheet(ctx, closed) : openPrivacySheet(ctx, closed);
    open.set(name, handle);
  };

  bus.on('ui:open', ({ sheet }) => {
    if (sheet === 'settings' || sheet === 'about' || sheet === 'privacy') show(sheet);
  });

  const actions: FooterActions = {
    about: () => show('about'),
    privacy: () => show('privacy'),
    shortcuts: () => bus.emit('ui:open', { sheet: 'shortcuts' }),
  };
  const render = () => renderFooter(footer, ctx, actions);
  store.select((s) => s.kids, render);
  onLangChange(render);
  render();
}
