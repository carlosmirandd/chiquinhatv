/**
 * The policy documents the privacy sheet points to, and how they are offered (DOM-free, see policyLinks.test.ts).
 *
 * Kids mode has no outbound links: the documents are named in plain text, and their links appear only after the
 * parental gate ("Para adultos"), so the policies stay one adult step away.
 */
import { GOOGLE_PRIVACY_URL, YOUTUBE_TERMS_URL } from './strings';

export interface PolicyDoc {
  /** i18n key of the document's name, shown as plain text in kids mode. */
  nameKey: string;
  /** i18n key of the link's label. */
  linkKey: string;
  href: string;
  /** Opens in a new tab (and says so to screen readers). */
  newTab: boolean;
}

/**
 * Our full policy page, the YouTube Terms of Service and the Google Privacy Policy. In kids mode (links shown only
 * to a grown-up, after the gate) our page opens in a new tab too, so the kids app itself never navigates away.
 */
export function policyDocs(privacyPage: string, opts: { kids?: boolean } = {}): PolicyDoc[] {
  return [
    { nameKey: 'privacy.ownPolicy', linkKey: 'privacy.full', href: privacyPage, newTab: !!opts.kids },
    { nameKey: 'privacy.ytTerms', linkKey: 'privacy.ytTerms', href: YOUTUBE_TERMS_URL, newTab: true },
    {
      nameKey: 'privacy.googlePrivacy',
      linkKey: 'privacy.googlePrivacy',
      href: GOOGLE_PRIVACY_URL,
      newTab: true,
    },
  ];
}

/** 'direct': real links. 'gated' (kids mode): names only, the links behind the parental gate. */
export function privacyAccess(kids: boolean): 'direct' | 'gated' {
  return kids ? 'gated' : 'direct';
}

/** The footer's "Privacidade": a real link to the policy page, except in kids mode (a button with no href). */
export function footerPrivacyHref(kids: boolean, privacyPage: string): string | null {
  return kids ? null : privacyPage;
}
