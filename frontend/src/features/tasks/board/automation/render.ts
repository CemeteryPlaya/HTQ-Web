/**
 * Текст фраз автоматизации: значение места, фраза целиком, предложение
 * «когда …, если … и …: …; …» для списка и название по умолчанию.
 */
import type { TFunction } from 'i18next';

import type { AutomationRefs } from './refs';
import {
  missingSlots, phraseSpec, triggerRole, visibleSlots, type Params, type PhraseSpec, type Role,
  type Slot,
} from './phrases';
import type { AutomationKind, Step } from './types';

const KEY = 'tasks.automation';

export const phraseKey = (spec: PhraseSpec) => `${KEY}.phrase.${spec.role}.${spec.type}`;

export const choiceKey = (spec: PhraseSpec, slot: Slot, value: unknown) =>
  `${KEY}.choice.${spec.role}.${spec.type}.${slot.name}.${String(value)}`;

/** Подпись варианта `choice`. Пустая подпись в тексте пропадает, а в поле
 * выбора видна как «—». У места с `labelBy` подпись — по значению того места
 * («по приоритету, сначала важные», а не «по возрастанию»). */
export function choiceLabel(t: TFunction, spec: PhraseSpec, slot: Slot, value: unknown,
  params?: Params): string {
  const plain = t(choiceKey(spec, slot, value), { defaultValue: String(value) });
  if (!slot.labelBy || !params) return plain;
  return t(`${KEY}.choice.${spec.role}.${spec.type}.${slot.name}_by.${String(params[slot.labelBy])}.${String(value)}`,
    { defaultValue: plain });
}

/** Подпись операции своего поля — у неё свой набор на роль (`fieldOp`). */
export function fieldOpLabel(t: TFunction, spec: PhraseSpec, op: string): string {
  return t(`${KEY}.choice.${spec.role}.${spec.type}.op.${op}`, { defaultValue: op });
}

function quoted(t: TFunction, slot: Slot, value: string): string {
  if (slot.fmt) return t(`${KEY}.${slot.fmt}`, { value });
  return `«${value}»`;
}

function anyText(t: TFunction, slot: Slot): string {
  return slot.any ? t(`${KEY}.${slot.any}`) : t(`${KEY}.placeholder`);
}

export function personName(refs: AutomationRefs, id: number): string {
  return refs.people.get(id) ?? `#${id}`;
}

export function columnTitle(refs: AutomationRefs, status: unknown): string {
  return refs.columns.find((column) => column.status === status)?.title ?? String(status);
}

function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return year && month && day ? `${day}.${month}.${year}` : iso;
}

/** Значение своего поля текстом — по типу поля. */
export function fieldValueText(t: TFunction, refs: AutomationRefs, fieldId: unknown, value: unknown): string {
  const field = refs.fields.find((item) => item.id === fieldId);
  if (value === null || value === undefined || value === '') return t(`${KEY}.placeholder`);
  if (field?.type === 'list') {
    return `«${field.options.find((option) => option.id === value)?.name ?? String(value)}»`;
  }
  if (field?.type === 'checkbox' || typeof value === 'boolean') {
    return value === true || value === 'true' ? t(`${KEY}.yes`) : t(`${KEY}.no`);
  }
  if (field?.type === 'date') return formatDate(String(value));
  if (field?.type === 'number') return String(value);
  return `«${String(value)}»`;
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export function weekdayLabel(t: TFunction, day: number): string {
  return t(`${KEY}.weekday.${day}`);
}

/** Текст одного места фразы. */
export function slotText(t: TFunction, refs: AutomationRefs, spec: PhraseSpec, slot: Slot,
  params: Params): string {
  const value = params[slot.name];
  const empty = value === null || value === undefined || value === ''
    || (Array.isArray(value) && value.length === 0);
  switch (slot.kind) {
    case 'choice':
      return choiceLabel(t, spec, slot, value, params);
    case 'multiChoice':
      return empty ? t(`${KEY}.placeholder`)
        : (value as unknown[]).map((item) => choiceLabel(t, spec, slot, item, params)).join(', ');
    case 'priority':
      return empty ? anyText(t, slot) : t(`${KEY}.priority.${String(value)}`);
    case 'fieldOp':
      return empty ? t(`${KEY}.placeholder`) : fieldOpLabel(t, spec, String(value));
    case 'fieldValue':
      return fieldValueText(t, refs, params.field_id, value);
    case 'scope': {
      const scope = value as { status?: string | null } | null | undefined;
      if (!scope) return t(`${KEY}.scope.board`);
      if (!scope.status) return t(`${KEY}.scope.all`);
      return t(`${KEY}.scope.column`, { value: columnTitle(refs, scope.status) });
    }
    case 'dueOffset': {
      const offset = typeof value === 'number' ? value : 0;
      if (offset === 0) return t(`${KEY}.due.on`);
      const unit = params.working ? t(`${KEY}.due.workdays`) : t(`${KEY}.due.days`);
      return t(`${KEY}.due.${offset < 0 ? 'before' : 'after'}`, { count: Math.abs(offset), unit });
    }
    default:
      break;
  }
  if (empty) return anyText(t, slot);
  switch (slot.kind) {
    case 'column':
      return quoted(t, slot, columnTitle(refs, value));
    case 'label': {
      const label = refs.labels.find((item) => item.id === value);
      return quoted(t, slot, label?.name ?? t(`${KEY}.deleted`, { id: String(value) }));
    }
    case 'labels':
      return (value as number[]).map((id) => `«${refs.labels.find((item) => item.id === id)?.name
        ?? t(`${KEY}.deleted`, { id: String(id) })}»`).join(', ');
    case 'person':
      return quoted(t, slot, personName(refs, Number(value)));
    case 'people':
      return (value as number[]).map((id) => `«${personName(refs, id)}»`).join(', ');
    case 'field': {
      const field = refs.fields.find((item) => item.id === value);
      return quoted(t, slot, field?.name ?? t(`${KEY}.deleted`, { id: String(value) }));
    }
    case 'template': {
      const template = refs.templates.find((item) => item.id === value);
      return quoted(t, slot, template?.title ?? t(`${KEY}.deleted`, { id: String(value) }));
    }
    case 'number':
      return slot.fmt ? t(`${KEY}.${slot.fmt}`, { value: String(value) }) : String(value);
    case 'time':
      return slot.fmt ? t(`${KEY}.${slot.fmt}`, { value: String(value) }) : String(value);
    case 'weekdays':
      return WEEKDAYS.filter((day) => (value as number[]).includes(day))
        .map((day) => weekdayLabel(t, day)).join(', ');
    case 'longText': {
      const text = String(value);
      return quoted(t, slot, text.length > 80 ? `${text.slice(0, 79)}…` : text);
    }
    default:
      return quoted(t, slot, String(value));
  }
}

export type Token = { text: string } | { slot: Slot };

/** Шаблон фразы на куски: текст и видимые места. */
export function tokens(t: TFunction, spec: PhraseSpec, params: Params): Token[] {
  const template = t(phraseKey(spec), { defaultValue: spec.type });
  const visible = new Set(visibleSlots(spec, params).map((slot) => slot.name));
  const out: Token[] = [];
  for (const part of template.split(/(\[[a-z_]+\])/)) {
    const match = /^\[([a-z_]+)\]$/.exec(part);
    if (!match) {
      if (part) out.push({ text: part });
      continue;
    }
    const slot = spec.slots.find((item) => item.name === match[1]);
    if (slot && visible.has(slot.name)) out.push({ slot });
  }
  return out;
}

function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\s+([,.:;])/g, '$1').replace(/,(\s*[,:])/g, '$1').trim();
}

/** Необязательное место «тихое»: в тексте пропадает вместе с подписью, если
 * пусто или равно `quietWhen` (этап S4c — длинное «создать задачу»). */
export function isQuiet(slot: Slot, params: Params): boolean {
  const value = params[slot.name];
  if ('quietWhen' in slot && value === slot.quietWhen) return true;
  if (!slot.quiet) return false;
  return value === null || value === undefined || value === ''
    || (Array.isArray(value) && value.length === 0);
}

/** Подпись места; в конструкторе — без запятой-связки в начале. */
export function prefixText(t: TFunction, slot: Slot, edit = false): string {
  if (!slot.prefix) return '';
  const text = t(`${KEY}.${slot.prefix}`);
  return edit ? text.replace(/^[,\s]+/, '') : text;
}

/** Фраза шага текстом. Незнакомый тип — сам ключ типа (сторож-зеркало не
 * даст ему появиться, но старые данные бывают). */
export function stepText(t: TFunction, refs: AutomationRefs, role: Role, step: Step): string {
  const spec = phraseSpec(role, step.type);
  if (!spec) return step.type;
  return tidy(tokens(t, spec, step).map((token) => {
    if ('text' in token) return token.text;
    if (isQuiet(token.slot, step)) return '';
    const value = slotText(t, refs, spec, token.slot, step);
    return token.slot.prefix ? `${prefixText(t, token.slot)} ${value}` : value;
  }).join(''));
}

export const capitalize = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);

/** Начало предложения: «когда …, если … и …» (у кнопки на карточке — только
 * условия). Пустая строка — нечего сказать до действий. */
export function sentenceHead(t: TFunction, refs: AutomationRefs, automation: {
  kind: AutomationKind; trigger: Step; conditions: Step[];
}): string {
  const parts: string[] = [];
  if (automation.kind !== 'card_button' && automation.trigger.type) {
    parts.push(stepText(t, refs, triggerRole(automation.kind), automation.trigger));
  }
  if (automation.conditions.length) {
    parts.push(`${t(`${KEY}.sentence.if`)} ${automation.conditions
      .map((step) => stepText(t, refs, 'condition', step)).join(` ${t(`${KEY}.sentence.and`)} `)}`);
  }
  return parts.join(', ');
}

/** Предложение автоматизации для списка: «Когда …, если … и …: …; …». */
export function sentence(t: TFunction, refs: AutomationRefs, automation: {
  kind: AutomationKind; trigger: Step; conditions: Step[]; actions: Step[];
}): string {
  const head = sentenceHead(t, refs, automation);
  const actions = automation.actions.map((step) => stepText(t, refs, 'action', step)).join('; ');
  return capitalize(head ? `${head}: ${actions}` : actions);
}

/** Название по умолчанию — из фразы (спецификация §11: название обязательно). */
export function suggestedName(t: TFunction, refs: AutomationRefs, automation: {
  kind: AutomationKind; trigger: Step; conditions: Step[]; actions: Step[];
}): string {
  if (automation.kind === 'card_button' || automation.kind === 'board_button') {
    const first = automation.actions[0];
    return first ? capitalize(stepText(t, refs, 'action', first)).slice(0, 60) : '';
  }
  return sentence(t, refs, automation).slice(0, 200);
}

/** Шаг ещё не дописан: обязательное место пусто. */
export function incomplete(role: Role, step: Step): boolean {
  const spec = phraseSpec(role, step.type);
  return !spec || missingSlots(spec, step).length > 0;
}
