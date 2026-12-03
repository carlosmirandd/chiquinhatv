/**
 * TV detection. TV mode (the 10-foot UI) is switched on automatically the first time the app opens on a TV;
 * afterwards the viewer's choice in the settings wins. `?tv=1` forces it on, `?tv=0` forces it off.
 *
 * Pure — see detect.test.ts.
 */

/**
 * User agents of smart TVs and TV sticks: Samsung (Tizen, SMART-TV), LG (Web0S/webOS, NetCast), Amazon Fire TV
 * (AFTxx models), Sony BRAVIA, Android TV / Google TV / Chromecast (CrKey), Hisense VIDAA, Panasonic Viera,
 * Philips, and any HbbTV browser.
 */
const TV_UA =
  /Tizen|Web0S|webOS\.TV|\bwebOS\b.*\bTV\b|SMART-TV|SmartTV|\bAFT[A-Z0-9]{1,6}\b|BRAVIA|Android ?TV|Google ?TV|Chromecast|CrKey|HbbTV|NetCast|VIDAA|Viera|PhilipsTV|NETTV/i;

export function isTvUserAgent(ua: string): boolean {
  return TV_UA.test(ua);
}

/** `?tv=1|true|on|sim` → true, `?tv=0|false|off|nao` → false, absent/other → null. */
export function tvParam(search: string): boolean | null {
  let value: string | null;
  try {
    value = new URLSearchParams(search).get('tv');
  } catch {
    return null;
  }
  if (value === null) return null;
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'on', 'sim', 'yes', ''].includes(v)) return true;
  if (['0', 'false', 'off', 'nao', 'não', 'no'].includes(v)) return false;
  return null;
}

export interface TvDetectionInput {
  userAgent: string;
  search: string;
  /** Platform objects found on `window` (Tizen's `tizen`, webOS's `webOS`/`PalmSystem`). */
  platform?: { tizen?: boolean; webos?: boolean };
  /** TV mode was already switched on automatically once (the viewer may have switched it off since). */
  autoApplied: boolean;
}

/**
 * - 'force-on' / 'force-off': the URL asks for it (applied on every load that carries the parameter);
 * - 'auto-on': first visit from a TV → switch on once and remember that it was done;
 * - 'keep': leave the stored preference alone.
 */
export type TvDecision = 'force-on' | 'force-off' | 'auto-on' | 'keep';

export function decideTvMode(input: TvDetectionInput): TvDecision {
  const param = tvParam(input.search);
  if (param === true) return 'force-on';
  if (param === false) return 'force-off';
  if (input.autoApplied) return 'keep';
  const onTv = isTvUserAgent(input.userAgent) || !!input.platform?.tizen || !!input.platform?.webos;
  return onTv ? 'auto-on' : 'keep';
}
