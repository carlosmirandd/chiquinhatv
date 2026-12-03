/**
 * Parent menu, shown in the gate sheet once the grown-up question was answered:
 * today's TV time and bedtime status (grown-ups only — never on the child-facing strip), then
 * "Ligar a TV agora" (when the TV sleeps), "Configurações infantis", "Imprimir agenda de hoje" (a visual schedule of
 * the kids channel, see ../print/agenda.ts), "Como travar a tela" (the static page travar-tela.html, same tab, like
 * the privacy policy), "Sair do modo infantil" and "Fechar". Being behind the gate, this is the one place of kids
 * mode that may lead out of the TV.
 */
import { CONFIG } from '../../config';
import { formatClock } from '../../core/time';
import { isKidsChannel } from '../../data/grade';
import { getLang, locale, t } from '../../i18n';
import { h } from '../dom';
import { icon, type IconName } from '../icons';
import { toast } from '../overlay';
import { printAgenda } from '../print/agenda';
import type { KidsApi } from './api';
import type { GateFlow } from './gate';
import { kidsNow } from './kidsClock';
import { agendaChannelId, lockHelpUrl } from './parentMenuLogic';
import { watchedMinutes } from './screenTimeLogic';
import { showKidsSettings } from './settingsSheet';

function statusRow(iconName: IconName, label: string, value: string, action?: HTMLElement | null): HTMLElement {
  return h(
    'li',
    { class: 'kids-menu__row' },
    h('span', { class: 'kids-menu__icon', attrs: { 'aria-hidden': 'true' } }, icon(iconName)),
    h('p', { class: 'kids-menu__text' }, h('strong', { class: 'kids-menu__label', text: label }), h('span', { class: 'kids-menu__value', text: value })),
    action ?? null,
  );
}

function powerHint(api: KidsApi): string {
  const { player, store } = api.ctx;
  switch (player.offReason) {
    case 'bedtime':
      return t('kids.menu.powerOnBedtime', store.get().bedtime.wakeAt);
    case 'limit':
      return t('kids.menu.powerOnLimit');
    case 'hold':
      return t('kids.menu.powerOnHold');
    default:
      return t('kids.menu.powerOnOther');
  }
}

export function buildParentMenu(api: KidsApi, flow: GateFlow): HTMLElement {
  const { ctx } = api;
  const { player, store } = ctx;
  const now = kidsNow(ctx);
  const s = store.get();
  const rerender = () => showParentMenu(api, flow);

  // ---- Today's TV time ----
  const record = api.screenTime.today(now);
  const used = watchedMinutes(record);
  const limit = s.kidsSettings.dailyLimitMin;
  const timeValue = limit
    ? `${t('kids.menu.usedOf', used, limit)} · ${t('kids.menu.remaining', Math.ceil(api.screenTime.remaining(now) / 60))}`
    : t('kids.menu.used', used);

  // ---- Bedtime ----
  const bed = api.bedtime.status(now);
  const times = t('kids.menu.bedtimeTimes', s.bedtime.windDownAt, s.bedtime.offAt, s.bedtime.wakeAt);
  let bedValue = s.bedtime.enabled ? times : t('kids.menu.bedtimeOff');
  let bedAction: HTMLElement | null = null;
  if (bed.active && bed.pausedUntil) {
    bedValue = `${t('kids.menu.bedtimePaused', formatClock(bed.pausedUntil, locale()))} · ${times}`;
    bedAction = h('button', {
      class: 'btn btn--outline btn--sm',
      type: 'button',
      text: t('kids.menu.resume'),
      on: {
        click: () => {
          api.bedtime.resume();
          api.enforce();
          toast(t('kids.toast.bedtimeResumed'), { icon: 'moon' });
          rerender();
        },
      },
    });
  } else if (bed.active && bed.phase === 'winddown') {
    bedAction = h('button', {
      class: 'btn btn--outline btn--sm',
      type: 'button',
      text: t('kids.menu.pause', s.bedtime.wakeAt),
      on: {
        click: () => {
          const until = api.bedtime.pause();
          api.enforce();
          toast(t('kids.toast.bedtimePaused', formatClock(until, locale())), { icon: 'check' });
          rerender();
        },
      },
    });
  }

  // ---- Actions ----
  const actions: HTMLElement[] = [];
  if (!player.isPoweredOn) {
    actions.push(
      h(
        'div',
        { class: 'kids-menu__primary' },
        h(
          'button',
          {
            class: 'btn btn--primary btn--lg btn--block',
            type: 'button',
            on: {
              click: () => {
                flow.close();
                api.powerOnNow();
              },
            },
          },
          icon('power'),
          h('span', { text: t('kids.menu.powerOn') }),
        ),
        h('p', { class: 'field__hint', text: powerHint(api) }),
      ),
    );
  }
  actions.push(
    h(
      'button',
      {
        class: 'btn btn--outline btn--lg btn--block',
        type: 'button',
        on: { click: () => showKidsSettings(api, flow, { onDone: rerender, cancelLabel: t('common.back') }) },
      },
      icon('settings'),
      h('span', { text: t('kids.menu.settings') }),
    ),
  );
  // Today's visual schedule on paper. Left out on TVs (their browsers cannot print) and without a kids channel.
  const agendaId =
    s.tvMode || typeof window.print !== 'function'
      ? null
      : agendaChannelId(s.channelId, ctx.grade.channels(), isKidsChannel, CONFIG.defaultKidsChannel);
  if (agendaId) {
    actions.push(
      h(
        'button',
        {
          class: 'btn btn--outline btn--lg btn--block',
          type: 'button',
          on: { click: () => printAgenda({ channelId: agendaId, kids: true }) },
        },
        icon('print'),
        h('span', { text: t('kids.menu.print') }),
      ),
    );
  }
  actions.push(
    h(
      'a',
      { class: 'btn btn--outline btn--lg btn--block', href: lockHelpUrl(getLang()) },
      icon('lock'),
      h('span', { text: t('kids.menu.lockHelp') }),
    ),
  );
  actions.push(
    s.kids
      ? h(
          'button',
          {
            class: 'btn btn--outline btn--lg btn--block',
            type: 'button',
            on: {
              click: () => {
                flow.close();
                api.exit();
              },
            },
          },
          icon('unlock'),
          h('span', { text: t('kids.menu.exit') }),
        )
      : h(
          'button',
          {
            class: 'btn btn--outline btn--lg btn--block',
            type: 'button',
            on: {
              click: () => {
                flow.close();
                api.enter();
              },
            },
          },
          icon('smile'),
          h('span', { text: t('kids.menu.enter') }),
        ),
  );
  actions.push(h('button', { class: 'btn btn--ghost btn--lg btn--block', type: 'button', text: t('common.close'), on: { click: () => flow.close() } }));

  return h(
    'div',
    { class: 'kids-menu' },
    h('p', { class: 'kids-menu__intro muted', text: t('kids.menu.intro') }),
    h(
      'ul',
      { class: 'kids-menu__status' },
      statusRow('clock', t('kids.menu.today'), timeValue),
      statusRow('moonStars', t('kids.menu.bedtime'), bedValue, bedAction),
    ),
    h('div', { class: 'kids-menu__actions' }, actions),
    h('p', { class: 'kids-menu__privacy subtle' }, icon('lock'), h('span', { text: t('kids.menu.privacy') })),
  );
}

export function showParentMenu(api: KidsApi, flow: GateFlow): void {
  flow.show(t('kids.menu.title'), buildParentMenu(api, flow));
}
