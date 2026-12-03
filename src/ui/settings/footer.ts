/**
 * Site footer: small logo + tagline, links (About, Privacy, Shortcuts, GitHub), the YouTube attribution line and
 * the app version. In kids mode it keeps only About and Privacy, both as plain buttons (no outbound links for
 * children: the privacy sheet names the policies and shows their links only past the parental gate).
 */
import type { AppContext } from '../../app/context';
import { appUrl } from '../../app/paths';
import { CONFIG } from '../../config';
import { t } from '../../i18n';
import { h, replace } from '../dom';
import { icon } from '../icons';
import { i18nText } from './controls';
import { appVersion } from './data';
import { footerPrivacyHref } from './policyLinks';
import { externalLink, privacyPageUrl } from './sheets';

export interface FooterActions {
  about(): void;
  privacy(): void;
  shortcuts(): void;
}

export function renderFooter(footer: HTMLElement, ctx: AppContext, actions: FooterActions): void {
  const kids = ctx.store.get().kids;
  footer.classList.add('footer');

  const button = (key: string, onClick: () => void) =>
    h('button', { class: 'footer__link', type: 'button', attrs: { 'aria-haspopup': 'dialog' }, on: { click: onClick } }, i18nText('span', key));

  // A real link to the policy page (works in a new tab); a plain click opens the summary sheet instead.
  // Kids mode: a plain button (no href a long-press or middle-click could open); the sheet gates the links.
  const privacyHref = footerPrivacyHref(kids, privacyPageUrl());
  const privacy = privacyHref
    ? h(
        'a',
        {
          class: 'footer__link',
          href: privacyHref,
          on: {
            click: (e) => {
              const ev = e as MouseEvent;
              if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
              e.preventDefault();
              actions.privacy();
            },
          },
        },
        i18nText('span', 'footer.privacy'),
      )
    : button('footer.privacy', actions.privacy);

  const links: HTMLElement[] = [button('footer.about', actions.about), privacy];
  if (!kids) {
    links.push(button('footer.shortcuts', actions.shortcuts));
    links.push(externalLink(CONFIG.repoUrl, 'github', 'footer.github', 'footer__link'));
  }

  replace(
    footer,
    h(
      'div',
      { class: 'footer__inner' },
      h(
        'div',
        { class: 'footer__brand' },
        h('img', { class: 'footer__logo', src: appUrl('icons/logo.svg'), alt: '', width: 32, height: 32, attrs: { decoding: 'async', loading: 'lazy' } }),
        h(
          'div',
          { class: 'footer__brand-text' },
          h('p', { class: 'footer__name' }, 'Chiquinha', h('span', { text: 'TV' })),
          i18nText('p', 'app.tagline', 'footer__tagline'),
        ),
      ),
      h(
        'nav',
        { class: 'footer__nav', attrs: { 'aria-label': t('footer.nav'), 'data-i18n-aria-label': 'footer.nav' } },
        h(
          'ul',
          { class: 'footer__links', attrs: { role: 'list' } },
          links.map((link) => h('li', null, link)),
        ),
      ),
      h('p', { class: 'footer__legal' }, icon('play'), i18nText('span', 'footer.attribution')),
      h(
        'p',
        { class: 'footer__meta' },
        h('span', { class: 'footer__version', text: `v${appVersion()}` }),
        h('span', { attrs: { 'aria-hidden': 'true' }, text: '·' }),
        i18nText('span', 'footer.madeIn'),
        icon('heart'),
      ),
    ),
  );
}
