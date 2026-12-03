/**
 * Pure helpers of the parent menu (parentMenu.ts) — see parentMenuLogic.test.ts.
 */
import { appUrl } from '../../app/paths';
import type { Lang } from '../../types';

/**
 * Channel printed by "Imprimir agenda de hoje": the tuned channel when it is a kids channel, else the default kids
 * channel, else the first kids channel. Null when the grade has no kids channel (the button is then left out).
 */
export function agendaChannelId<C extends { id: string }>(
  tunedId: string | null,
  channels: readonly C[],
  isKids: (channel: C) => boolean,
  defaultKidsId: string,
): string | null {
  const kids = channels.filter(isKids);
  const pick = kids.find((c) => c.id === tunedId) ?? kids.find((c) => c.id === defaultKidsId) ?? kids[0];
  return pick?.id ?? null;
}

/**
 * "Como travar a tela": the static help page at the app root (public/travar-tela.html). appUrl() resolves it the same
 * way from the /kids/ entry and from `?modo=kids`; English readers land on its English half.
 */
export function lockHelpUrl(lang: Lang, href?: string): string {
  return appUrl('travar-tela.html', href) + (lang === 'en' ? '#en' : '');
}
