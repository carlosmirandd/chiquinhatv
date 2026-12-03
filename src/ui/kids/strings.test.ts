import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang, t } from '../../i18n';
import './strings';

beforeEach(() => {
  // setLang() writes <html lang>.
  vi.stubGlobal('document', { documentElement: {} });
});

afterEach(() => {
  setLang('pt');
  vi.unstubAllGlobals();
});

describe('parental gate labels', () => {
  // WCAG 2.5.3 (label in name): speech-input users say what they see, "OK".
  it.each(['pt', 'en'] as const)('the OK key’s accessible name starts with its visible text (%s)', (lang) => {
    setLang(lang);
    expect(t('kids.gate.okAria').startsWith(t('kids.gate.ok'))).toBe(true);
  });
});
