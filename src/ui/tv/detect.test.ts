import { describe, expect, it } from 'vitest';
import { decideTvMode, isTvUserAgent, tvParam } from './detect';

const TV_UAS = [
  // Samsung Tizen
  'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari/537.36',
  // LG webOS
  'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager',
  // Amazon Fire TV
  'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/108.0 Mobile Safari/537.36',
  // Sony BRAVIA (Android TV)
  'Mozilla/5.0 (Linux; Android 10; BRAVIA 4K VH2 Build/QTG3.200305.006.S292) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/88.0 Safari/537.36',
  // Chromecast with Google TV
  'Mozilla/5.0 (Linux; Android 12.0; Build/STTL.240206.002) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0 Safari/537.36 CrKey/1.56.500000 DeviceType/AndroidTV',
  // HbbTV
  'Mozilla/5.0 (Linux; Opera TV Store/5581; HbbTV/1.2.1 (; Philips; ; ; ; ) CE-HTML/1.0 NETTV/4.4.1) AppleWebKit/537.36',
  // Hisense VIDAA
  'Mozilla/5.0 (Linux; VIDAA 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/72.0 Safari/537.36',
];

const NOT_TV = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
];

describe('isTvUserAgent', () => {
  it.each(TV_UAS)('detects a TV: %s', (ua) => expect(isTvUserAgent(ua)).toBe(true));
  it.each(NOT_TV)('does not flag phones and computers: %s', (ua) => expect(isTvUserAgent(ua)).toBe(false));
});

describe('tvParam', () => {
  it('reads ?tv=1 / ?tv=0', () => {
    expect(tvParam('?tv=1')).toBe(true);
    expect(tvParam('?canal=101&tv=true')).toBe(true);
    expect(tvParam('?tv')).toBe(true);
    expect(tvParam('?tv=0')).toBe(false);
    expect(tvParam('?tv=off')).toBe(false);
    expect(tvParam('?canal=101')).toBeNull();
    expect(tvParam('?tv=maybe')).toBeNull();
  });
});

describe('decideTvMode', () => {
  const desktop = NOT_TV[0]!;
  const tizen = TV_UAS[0]!;

  it('switches TV mode on once, the first time the app opens on a TV', () => {
    expect(decideTvMode({ userAgent: tizen, search: '', autoApplied: false })).toBe('auto-on');
    // Later visits keep the viewer's own choice (they may have switched it off in the settings).
    expect(decideTvMode({ userAgent: tizen, search: '', autoApplied: true })).toBe('keep');
  });

  it('uses platform objects when the user agent hides the TV', () => {
    expect(
      decideTvMode({ userAgent: desktop, search: '', platform: { tizen: true }, autoApplied: false }),
    ).toBe('auto-on');
    expect(
      decideTvMode({ userAgent: desktop, search: '', platform: { webos: true }, autoApplied: false }),
    ).toBe('auto-on');
  });

  it('leaves computers alone', () => {
    expect(decideTvMode({ userAgent: desktop, search: '', autoApplied: false })).toBe('keep');
  });

  it('lets the URL force it either way', () => {
    expect(decideTvMode({ userAgent: desktop, search: '?tv=1', autoApplied: true })).toBe('force-on');
    expect(decideTvMode({ userAgent: tizen, search: '?tv=0', autoApplied: false })).toBe('force-off');
  });
});
