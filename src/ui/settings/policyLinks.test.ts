import { describe, expect, it } from 'vitest';
import { footerPrivacyHref, policyDocs, privacyAccess } from './policyLinks';
import { GOOGLE_PRIVACY_URL, YOUTUBE_TERMS_URL } from './strings';

const PAGE = './privacidade.html';

describe('policy links and kids mode (no outbound links for children)', () => {
  it('lists the three documents: our policy page, YouTube Terms, Google Privacy', () => {
    expect(policyDocs(PAGE).map((d) => d.href)).toEqual([PAGE, YOUTUBE_TERMS_URL, GOOGLE_PRIVACY_URL]);
    // Each has a plain-text name (shown to children) besides its link label.
    for (const doc of policyDocs(PAGE)) expect(doc.nameKey).toMatch(/^privacy\./);
  });

  it('opens the external documents in a new tab; our page in the same tab outside kids mode', () => {
    expect(policyDocs(PAGE).map((d) => d.newTab)).toEqual([false, true, true]);
  });

  it('in kids mode, every document opens in a new tab (the kids app stays put) once a grown-up passed the gate', () => {
    expect(policyDocs(PAGE, { kids: true }).every((d) => d.newTab)).toBe(true);
  });

  it('gives direct links to grown-ups and only names (links behind the parental gate) in kids mode', () => {
    expect(privacyAccess(false)).toBe('direct');
    expect(privacyAccess(true)).toBe('gated');
  });

  it('makes the footer entry a plain button (no href to long-press or middle-click) in kids mode', () => {
    expect(footerPrivacyHref(false, PAGE)).toBe(PAGE);
    expect(footerPrivacyHref(true, PAGE)).toBeNull();
  });
});
