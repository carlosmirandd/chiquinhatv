/**
 * Hidden remote-control key tester, opened with `?debug=keys`. It shows what each button really sends
 * (key, code, keyCode) and how the app reads it, without running any action — handy to support a new TV.
 * Rendered as a sheet, so the player is in standby while it is open (nothing is drawn over the video).
 */
import './strings';
import { t } from '../../i18n';
import { h, replace } from '../dom';
import { icon } from '../icons';
import { openSheet } from '../overlay';
import { isTvUserAgent } from './detect';
import { describeAction, normalizeKey } from './keys';

const MAX_ROWS = 14;

export interface KeyTesterInfo {
  tvMode: boolean;
  tizenKeys: number;
}

export function openKeyTester(info: KeyTesterInfo): void {
  const log = h('ol', { class: 'tv-keytest__log', attrs: { 'aria-live': 'polite', reversed: true } });
  const empty = h('p', { class: 'tv-keytest__empty', text: t('tv.debug.empty') });
  const closeBtn = h(
    'button',
    { class: 'btn btn--primary', attrs: { type: 'button' } },
    icon('close'),
    t('tv.debug.close'),
  );

  const onKey = (e: KeyboardEvent) => {
    const action = normalizeKey(e);
    const row = h(
      'li',
      { class: 'tv-keytest__row' },
      h('span', { class: 'tv-keytest__cell' }, h('b', { text: 'key ' }), JSON.stringify(e.key ?? null)),
      h('span', { class: 'tv-keytest__cell' }, h('b', { text: 'code ' }), JSON.stringify(e.code ?? null)),
      h(
        'span',
        { class: 'tv-keytest__cell' },
        h('b', { text: 'keyCode ' }),
        String(e.keyCode || e.which || 0),
      ),
      h(
        'span',
        { class: 'tv-keytest__cell tv-keytest__cell--action' },
        h('b', { text: `${t('tv.debug.action')} ` }),
        describeAction(action),
      ),
    );
    empty.hidden = true;
    log.prepend(row);
    while (log.children.length > MAX_ROWS) log.lastElementChild?.remove();
    // OK/Enter still activates the focused "Close test" button and Tab still moves focus; everything else
    // (Back included) is swallowed so no app action runs while testing.
    const passThrough = e.key === 'Tab' || action?.type === 'enter';
    if (!passThrough) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  window.addEventListener('keydown', onKey, true);

  const device = h(
    'dl',
    { class: 'tv-keytest__device' },
    h('dt', { text: t('tv.debug.device') }),
    h('dd', { class: 'tv-keytest__ua', text: navigator.userAgent }),
    h('dd', { text: t('tv.debug.tvDetected', isTvUserAgent(navigator.userAgent)) }),
    h('dd', { text: t('tv.debug.tvMode', info.tvMode) }),
    h('dd', { text: t('tv.debug.tizen', info.tizenKeys) }),
  );

  const body = h('div', { class: 'tv-keytest' });
  replace(body, h('p', { class: 'muted', text: t('tv.debug.hint') }), device, empty, log);

  const sheet = openSheet({
    title: t('tv.debug.title'),
    body,
    footer: closeBtn,
    wide: true,
    className: 'tv-sheet tv-sheet--keytest',
    initialFocus: closeBtn,
    onClose: () => window.removeEventListener('keydown', onKey, true),
  });
  closeBtn.addEventListener('click', () => sheet.close());
}
