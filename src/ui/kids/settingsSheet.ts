/**
 * Kids settings (parents only, shown after the gate): bedtime, daily screen time, tap between programs and
 * transition cues. Edits are kept in a draft and applied with "Salvar", so half-typed times never take effect.
 * Saving also keeps the device's current time zone with the settings: bedtime and the screen-time day follow it, even
 * if the device's zone is changed later (kidsClock.ts). When the device is in another zone by then, a note says so.
 */
import { localTimeZone } from '../../core/time';
import { isKidsChannel } from '../../data/grade';
import { locale, t, tx } from '../../i18n';
import type { BedtimeSettings, KidsSettings } from '../../state/store';
import { h, setAttr, setText } from '../dom';
import { icon, type IconName } from '../icons';
import { zoneOffsetText, zonesDiffer } from '../guide/timeZoneLogic';
import { toast } from '../overlay';
import type { KidsApi } from './api';
import { validateBedtime } from './bedtimeLogic';
import type { GateFlow } from './gate';
import { isTimeZone, kidsNow } from './kidsClock';
import { LIMIT_CHOICES, watchedMinutes } from './screenTimeLogic';

export interface SettingsViewOptions {
  /** Called after saving or cancelling. */
  onDone(saved: boolean): void;
  /** Label of the secondary button ("Cancelar" when opened directly, "Voltar" from the parent menu). */
  cancelLabel?: string;
}

let uid = 0;
const nextId = (name: string) => `kids-settings-${name}-${++uid}`;

function section(title: string, iconName: IconName, ...children: Node[]): HTMLElement {
  const id = nextId('section');
  return h(
    'section',
    { class: 'kids-settings__section', attrs: { 'aria-labelledby': id } },
    h('h3', { class: 'kids-settings__heading', id }, icon(iconName), h('span', { text: title })),
    ...children,
  );
}

/** A labelled switch row (label + hint on the left, switch on the right). */
function switchRow(label: string, hint: string, checked: boolean, onChange: (on: boolean) => void): { row: HTMLElement; input: HTMLInputElement } {
  const id = nextId('switch');
  const hintId = `${id}-hint`;
  const input = h('input', {
    type: 'checkbox',
    id,
    checked,
    attrs: { role: 'switch', 'aria-describedby': hintId },
    on: { change: () => onChange(input.checked) },
  });
  const row = h(
    'div',
    { class: 'kids-settings__row' },
    h(
      'div',
      { class: 'kids-settings__text' },
      h('label', { class: 'kids-settings__label', attrs: { for: id }, text: label }),
      h('p', { class: 'field__hint', id: hintId, text: hint }),
    ),
    h('span', { class: 'switch' }, input, h('span', { attrs: { 'aria-hidden': 'true' } })),
  );
  return { row, input };
}

/** "Horário de Brasília (UTC−3)": the zone's localized name, with its offset now. */
function zoneLabel(timeZone: string, at: number): string {
  const offset = zoneOffsetText(timeZone, at);
  try {
    const name = new Intl.DateTimeFormat(locale(), { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(new Date(at))
      .find((p) => p.type === 'timeZoneName')?.value;
    if (name && !/^(?:GMT|UTC)(?:[+−-]|$)/.test(name)) return `${name} (${offset})`;
  } catch {}
  return `${timeZone.replace(/_/g, ' ')} (${offset})`;
}

function timeField(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const id = nextId('time');
  const input = h('input', {
    class: 'input kids-settings__time',
    type: 'time',
    id,
    value,
    attrs: { required: true, step: 60 },
    on: { input: () => onChange(input.value), change: () => onChange(input.value) },
  });
  return h('div', { class: 'field' }, h('label', { class: 'field__label', attrs: { for: id }, text: label }), input);
}

/** Build the settings view for a gate sheet. */
export function buildSettingsView(api: KidsApi, opts: SettingsViewOptions): HTMLElement {
  const { ctx } = api;
  const state = ctx.store.get();
  const bedtime: BedtimeSettings = { ...state.bedtime };
  const kids: KidsSettings = { ...state.kidsSettings };

  // ---- Bedtime ----
  const issue = h('p', { class: 'kids-settings__issue', attrs: { 'aria-live': 'polite' } });
  const channelId = nextId('channel');
  const channelSelect = h('select', {
    class: 'select',
    id: channelId,
    on: { change: () => (bedtime.channelId = channelSelect.value) },
  });
  const kidsChannels = ctx.grade
    .channels()
    .filter(isKidsChannel)
    // Channels tagged for bedtime first, then by number.
    .sort((a, b) => Number(!!b.tags?.includes('bedtime')) - Number(!!a.tags?.includes('bedtime')) || a.number - b.number);
  for (const c of kidsChannels) channelSelect.append(h('option', { value: c.id, text: `${c.number} · ${tx(c.name)}` }));
  if (!kidsChannels.some((c) => c.id === bedtime.channelId)) {
    channelSelect.prepend(h('option', { value: bedtime.channelId, text: t('kids.settings.channelMissing', bedtime.channelId) }));
  }
  channelSelect.value = bedtime.channelId;

  const fields = h(
    'fieldset',
    { class: 'kids-settings__fields', disabled: !bedtime.enabled },
    h('legend', { class: 'visually-hidden', text: t('kids.settings.bedtime') }),
    h(
      'div',
      { class: 'kids-settings__times' },
      timeField(t('kids.settings.windDownAt'), bedtime.windDownAt, (v) => ((bedtime.windDownAt = v), validate())),
      timeField(t('kids.settings.offAt'), bedtime.offAt, (v) => ((bedtime.offAt = v), validate())),
      timeField(t('kids.settings.wakeAt'), bedtime.wakeAt, (v) => ((bedtime.wakeAt = v), validate())),
    ),
    h('div', { class: 'field' }, h('label', { class: 'field__label', attrs: { for: channelId }, text: t('kids.settings.channel') }), channelSelect),
    issue,
  );
  const bedtimeSwitch = switchRow(t('kids.settings.bedtimeOn'), t('kids.settings.bedtimeHint'), bedtime.enabled, (on) => {
    bedtime.enabled = on;
    fields.disabled = !on;
    validate();
  });

  // ---- Daily limit ----
  const limitButtons = LIMIT_CHOICES.map((min) =>
    h('button', {
      class: 'chip kids-settings__limit',
      type: 'button',
      text: min ? t('common.min', min) : t('kids.settings.limitOff'),
      attrs: { 'aria-pressed': String(kids.dailyLimitMin === min) },
      on: {
        click: () => {
          kids.dailyLimitMin = min;
          limitButtons.forEach((b, i) => setAttr(b, 'aria-pressed', String(LIMIT_CHOICES[i] === min)));
        },
      },
    }),
  );
  const used = watchedMinutes(api.screenTime.today());

  // ---- Time zone ----
  // The routine follows the zone saved last time; saving now adopts the device's current zone. Say so if they differ.
  const now = kidsNow(ctx);
  const deviceZone = localTimeZone();
  const savedZone = isTimeZone(kids.timeZone) ? kids.timeZone : null;
  const zoneNote =
    savedZone && zonesDiffer(savedZone, deviceZone, now, 1)
      ? h('p', { class: 'field__hint kids-settings__zone', text: t('kids.settings.zoneChanged', zoneLabel(savedZone, now), zoneLabel(deviceZone, now)) })
      : null;

  // ---- Routine ----
  const tap = switchRow(t('kids.settings.tap'), t('kids.settings.tapHint'), kids.tapBetweenPrograms, (on) => (kids.tapBetweenPrograms = on));
  const cues = switchRow(t('kids.settings.cues'), t('kids.settings.cuesHint'), kids.transitionCues, (on) => (kids.transitionCues = on));

  // ---- Actions ----
  const save = h('button', {
    class: 'btn btn--primary btn--lg',
    type: 'button',
    on: {
      click: () => {
        if (validate()) return;
        ctx.store.set({ bedtime: { ...bedtime }, kidsSettings: { ...kids, timeZone: deviceZone } });
        api.enforce();
        toast(t('kids.settings.saved'), { icon: 'check' });
        opts.onDone(true);
      },
    },
  }, icon('check'), h('span', { text: t('common.save') }));
  const cancel = h('button', {
    class: 'btn btn--ghost btn--lg',
    type: 'button',
    text: opts.cancelLabel ?? t('common.cancel'),
    on: { click: () => opts.onDone(false) },
  });

  /** Show the first problem with the bedtime times (if enabled); returns it. */
  function validate(): string | null {
    const problem = bedtime.enabled ? validateBedtime(bedtime) : null;
    setText(issue, problem ? t(`kids.settings.issue.${problem}`) : '');
    issue.hidden = !problem;
    save.disabled = !!problem;
    return problem;
  }
  validate();

  return h(
    'div',
    { class: 'kids-settings' },
    section(t('kids.settings.bedtime'), 'moonStars', bedtimeSwitch.row, fields),
    section(
      t('kids.settings.limit'),
      'clock',
      h('div', { class: 'kids-settings__limits', attrs: { role: 'group', 'aria-label': t('kids.settings.limit') } }, limitButtons),
      h('p', { class: 'field__hint', text: `${t('kids.settings.usedToday', used)} ${t('kids.settings.limitHint')}` }),
    ),
    section(t('kids.settings.routine'), 'leaf', tap.row, cues.row),
    zoneNote,
    h(
      'details',
      { class: 'kids-settings__guidance' },
      h('summary', {}, icon('info'), h('span', { text: t('kids.settings.guidance') })),
      h('p', { text: t('kids.settings.guidanceText') }),
    ),
    h('p', { class: 'kids-settings__privacy subtle' }, icon('lock'), h('span', { text: t('kids.settings.privacy') })),
    h('div', { class: 'kids-settings__actions' }, cancel, save),
  );
}

/** Show the settings inside a gate sheet. */
export function showKidsSettings(api: KidsApi, flow: GateFlow, opts: SettingsViewOptions): void {
  flow.show(t('kids.settings.title'), buildSettingsView(api, opts));
}
