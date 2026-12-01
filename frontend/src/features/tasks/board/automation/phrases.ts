/**
 * Фразы автоматизации (этап S5, спецификация логики §16): у каждого типа
 * каталога — шаблон фразы с местами `[параметр]` и описание мест. Одна и та
 * же фраза рисуется текстом в списке и полями выбора в конструкторе
 * (`Phrase.tsx`), как в Trello.
 *
 * Шаблон — `tasks.automation.phrase.<роль>.<тип>`, подписи вариантов —
 * `tasks.automation.choice.<роль>.<тип>.<параметр>.<значение>`, обёртки и
 * «любой» — общие ключи `tasks.automation.fmt.*` / `tasks.automation.any.*`.
 * Сторож-зеркало `backend/apps/tasks/tests/test_automation_phrases_mirror.py`
 * сверяет типы этого реестра с каталогом сервера: новый тип без фразы валит
 * его. Записи — строго `phrase('<роль>', '<тип>', …)`: так их читает сторож.
 */
import type { BoardFieldType, TaskStatus } from '@/types/tasks';

import type { AutomationDraft, AutomationKind, RemovedRef, Step } from './types';

export type Role = 'trigger' | 'kind' | 'condition' | 'action';
export type Params = Record<string, unknown>;

export type SlotKind =
  | 'column' | 'label' | 'labels' | 'person' | 'people' | 'field' | 'fieldOp' | 'fieldValue'
  | 'template' | 'number' | 'text' | 'longText' | 'time' | 'weekdays' | 'choice' | 'multiChoice'
  | 'priority' | 'scope' | 'dueOffset';

export interface Slot {
  /** Параметр шага. */
  name: string;
  kind: SlotKind;
  /** Пусто (`null`) допустимо — показывается `any`. */
  optional?: boolean;
  /** Ключ текста для пустого значения. */
  any?: string;
  /** Ключ обёртки значения с `{{value}}`; без него имена — в «ёлочках». */
  fmt?: string;
  /** Варианты `choice`. */
  choices?: ReadonlyArray<string | boolean>;
  /** Подписи вариантов зависят от другого места (этап S5c: направление
   * сортировки — от того, по чему сортируют): ключ
   * `choice.<роль>.<тип>.<место>_by.<значение того места>.<вариант>`. */
  labelBy?: string;
  /** Только эти колонки (`column`). */
  statuses?: readonly TaskStatus[];
  /** Своё поле: употребление (`_check_field_use` сервера) — какие типы подходят. */
  fieldUse?: 'trigger' | 'condition' | 'set' | 'clear' | 'increment' | 'shift_date' | 'due_from' | 'sort';
  /** Числа: пределы и «не ноль». */
  min?: number;
  max?: number;
  nonZero?: boolean;
  /** Текст подставляет переменные `{cardname}`… */
  variables?: boolean;
  /** Место видно только при таких параметрах. */
  show?: (params: Params) => boolean;
  /** Подпись перед значением (ключ `tasks.automation.prefix.*`, этап S4c):
   * в тексте — вместе со значением, в конструкторе — всегда. */
  prefix?: string;
  /** В тексте место пропадает целиком, если пусто: необязательные части
   * длинной фразы не загромождают список. */
  quiet?: boolean;
  /** То же, когда значение равно этому (флажок «только если такой ещё нет»). */
  quietWhen?: unknown;
}

export interface PhraseSpec {
  role: Role;
  type: string;
  slots: Slot[];
  defaults: Params;
}

const NEGATE: Pick<Slot, 'kind' | 'choices'> = { kind: 'choice', choices: [false, true] };
const WORKING: Slot = { name: 'working', kind: 'choice', choices: [false, true] };

function phrase(role: Role, type: string, slots: Slot[] = [], defaults: Params = {}): PhraseSpec {
  return { role, type, slots, defaults };
}

const inDays = (p: Params) => p.mode === 'in_days';

export const PHRASES: readonly PhraseSpec[] = [
  // ── триггеры правил ───────────────────────────────────────────────────
  phrase('trigger', 'card_created', [
    { name: 'how', kind: 'choice', choices: ['created', 'arrived', 'any'] },
    { name: 'status', kind: 'column', optional: true, any: 'any.column_in' },
  ], { how: 'created', status: null }),
  phrase('trigger', 'moved', [
    { name: 'from_status', kind: 'column', optional: true, any: 'any.column_from' },
    { name: 'to_status', kind: 'column', optional: true, any: 'any.column_to' },
  ], { from_status: null, to_status: null }),
  phrase('trigger', 'completed'),
  phrase('trigger', 'uncompleted'),
  phrase('trigger', 'cancelled'),
  phrase('trigger', 'column_count', [
    { name: 'status', kind: 'column' },
    { name: 'op', kind: 'choice', choices: ['eq', 'gt', 'lt'] },
    { name: 'count', kind: 'number', min: 0, max: 100000 },
  ], { status: 'todo', op: 'gt', count: 10 }),
  phrase('trigger', 'label_added', [
    { name: 'label_id', kind: 'label', optional: true, any: 'any.label', fmt: 'fmt.label' },
  ], { label_id: null }),
  phrase('trigger', 'label_removed', [
    { name: 'label_id', kind: 'label', optional: true, any: 'any.label', fmt: 'fmt.label' },
  ], { label_id: null }),
  phrase('trigger', 'attachment_added'),
  phrase('trigger', 'assignee_added', [
    { name: 'user_id', kind: 'person', optional: true, any: 'any.person' },
  ], { user_id: null }),
  phrase('trigger', 'assignee_removed', [
    { name: 'user_id', kind: 'person', optional: true, any: 'any.person' },
  ], { user_id: null }),
  phrase('trigger', 'supervisor_set'),
  phrase('trigger', 'supervisor_removed'),
  phrase('trigger', 'due_set'),
  phrase('trigger', 'due_changed'),
  phrase('trigger', 'due_removed'),
  phrase('trigger', 'checklist_added', [
    { name: 'title', kind: 'text', optional: true, any: 'any.checklist', fmt: 'fmt.checklist' },
  ], { title: null }),
  phrase('trigger', 'checklist_completed', [
    { name: 'title', kind: 'text', optional: true, any: 'any.checklist', fmt: 'fmt.checklist' },
  ], { title: null }),
  phrase('trigger', 'checklist_uncompleted', [
    { name: 'title', kind: 'text', optional: true, any: 'any.in_checklist', fmt: 'fmt.in_checklist' },
  ], { title: null }),
  phrase('trigger', 'item_checked', [
    { name: 'text', kind: 'text', optional: true, any: 'any.item', fmt: 'fmt.item' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.in_checklist', fmt: 'fmt.in_checklist' },
  ], { text: null, checklist_title: null }),
  phrase('trigger', 'item_unchecked', [
    { name: 'text', kind: 'text', optional: true, any: 'any.item', fmt: 'fmt.item' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.in_checklist', fmt: 'fmt.in_checklist' },
  ], { text: null, checklist_title: null }),
  phrase('trigger', 'item_added', [
    { name: 'text', kind: 'text', optional: true, any: 'any.item', fmt: 'fmt.item' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.to_checklist', fmt: 'fmt.to_checklist' },
  ], { text: null, checklist_title: null }),
  phrase('trigger', 'comment_added', [
    { name: 'match', kind: 'choice', choices: ['any', 'starts_with', 'contains'] },
    { name: 'text', kind: 'text', show: (p) => p.match !== 'any' },
  ], { match: 'any', text: '' }),
  phrase('trigger', 'field_changed', [
    { name: 'field_id', kind: 'field', fieldUse: 'trigger' },
    { name: 'op', kind: 'fieldOp', fieldUse: 'trigger' },
    { name: 'value', kind: 'fieldValue', show: (p) => ['equals', 'gt', 'lt'].includes(String(p.op)) },
  ], { field_id: null, op: 'set', value: null }),
  phrase('trigger', 'fields_filled'),
  phrase('trigger', 'priority_changed', [
    { name: 'to', kind: 'priority', optional: true, any: 'any.priority' },
  ], { to: null }),
  phrase('trigger', 'subtasks_completed'),

  // ── кнопки и команды: «триггер» вида ─────────────────────────────────
  phrase('kind', 'card_button'),
  phrase('kind', 'board_button', [{ name: 'cards', kind: 'scope' }], { cards: null }),
  phrase('kind', 'due', [{ name: 'offset_days', kind: 'dueOffset' }], { offset_days: 0, working: false }),
  phrase('kind', 'schedule', [
    { name: 'freq', kind: 'choice', choices: ['daily', 'weekdays', 'weekly', 'monthly'] },
    { name: 'weekdays', kind: 'weekdays', show: (p) => p.freq === 'weekly' },
    { name: 'day_of_month', kind: 'number', min: 1, max: 31, fmt: 'fmt.day_of_month',
      show: (p) => p.freq === 'monthly' },
    { name: 'time', kind: 'time', fmt: 'fmt.time' },
    { name: 'cards', kind: 'scope' },
  ], { freq: 'daily', weekdays: [], day_of_month: null, time: '09:00', cards: null }),

  // ── условия ──────────────────────────────────────────────────────────
  phrase('condition', 'in_column', [
    { name: 'negate', ...NEGATE },
    { name: 'status', kind: 'column' },
  ], { status: null, negate: false }),
  phrase('condition', 'has_label', [
    { name: 'negate', ...NEGATE },
    { name: 'label_id', kind: 'label' },
  ], { label_id: null, negate: false }),
  phrase('condition', 'assigned', [
    { name: 'who', kind: 'choice', choices: ['anyone', 'nobody', 'user', 'only_user'] },
    { name: 'user_id', kind: 'person', show: (p) => p.who === 'user' || p.who === 'only_user' },
  ], { who: 'anyone', user_id: null }),
  phrase('condition', 'has_due', [{ name: 'negate', ...NEGATE }], { negate: false }),
  phrase('condition', 'due_window', [
    { name: 'negate', ...NEGATE },
    { name: 'window', kind: 'choice', choices: ['today', 'overdue', 'within_days', 'this_week', 'this_month'] },
    { name: 'days', kind: 'number', min: 1, max: 365, fmt: 'fmt.days', show: (p) => p.window === 'within_days' },
  ], { window: 'today', days: null, negate: false }),
  phrase('condition', 'checklists_complete'),
  phrase('condition', 'checklists_incomplete'),
  phrase('condition', 'has_checklist', [
    { name: 'negate', ...NEGATE },
    { name: 'title', kind: 'text' },
  ], { title: '', negate: false }),
  phrase('condition', 'title', [
    { name: 'negate', ...NEGATE },
    { name: 'match', kind: 'choice', choices: ['starts_with', 'contains'] },
    { name: 'text', kind: 'text' },
  ], { match: 'contains', text: '', negate: false }),
  phrase('condition', 'description', [
    { name: 'negate', ...NEGATE },
    { name: 'match', kind: 'choice', choices: ['starts_with', 'contains', 'empty'] },
    { name: 'text', kind: 'text', show: (p) => p.match !== 'empty' },
  ], { match: 'empty', text: '', negate: false }),
  phrase('condition', 'field', [
    { name: 'field_id', kind: 'field', fieldUse: 'condition' },
    { name: 'op', kind: 'fieldOp', fieldUse: 'condition' },
    { name: 'value', kind: 'fieldValue', show: (p) => ['equals', 'gt', 'lt'].includes(String(p.op)) },
  ], { field_id: null, op: 'set', value: null }),
  phrase('condition', 'fields_filled', [{ name: 'negate', ...NEGATE }], { negate: false }),
  phrase('condition', 'actor', [
    { name: 'op', kind: 'choice', choices: ['is', 'is_not', 'automation', 'person'] },
    { name: 'user_id', kind: 'person', show: (p) => p.op === 'is' || p.op === 'is_not' },
  ], { op: 'person', user_id: null }),
  phrase('condition', 'in_column_for', [
    { name: 'negate', ...NEGATE },
    { name: 'days', kind: 'number', min: 1, max: 365 },
    WORKING,
  ], { days: 5, working: true, negate: false }),
  phrase('condition', 'idle_for', [
    { name: 'negate', ...NEGATE },
    { name: 'days', kind: 'number', min: 1, max: 365 },
    WORKING,
  ], { days: 5, working: true, negate: false }),
  phrase('condition', 'actor_role', [
    { name: 'negate', ...NEGATE },
    { name: 'role', kind: 'choice', choices: ['assignee', 'supervisor', 'author', 'board_admin'] },
  ], { role: 'supervisor', negate: false }),
  phrase('condition', 'priority', [
    { name: 'op', kind: 'choice', choices: ['is', 'is_not', 'at_least', 'at_most'] },
    { name: 'value', kind: 'priority' },
  ], { op: 'at_least', value: 'high' }),
  phrase('condition', 'has_start', [{ name: 'negate', ...NEGATE }], { negate: false }),
  phrase('condition', 'has_open_subtasks', [{ name: 'negate', ...NEGATE }], { negate: false }),

  // ── действия ─────────────────────────────────────────────────────────
  phrase('action', 'move', [
    { name: 'status', kind: 'column' },
    { name: 'position', kind: 'choice', choices: ['bottom', 'top'] },
  ], { status: null, position: 'bottom' }),
  phrase('action', 'reposition', [
    { name: 'position', kind: 'choice', choices: ['top', 'bottom'] },
  ], { position: 'top' }),
  phrase('action', 'cancel'),
  phrase('action', 'complete'),
  phrase('action', 'block', [{ name: 'message', kind: 'longText' }], { message: '' }),
  phrase('action', 'add_label', [{ name: 'label_id', kind: 'label' }], { label_id: null }),
  phrase('action', 'remove_label', [{ name: 'label_id', kind: 'label' }], { label_id: null }),
  phrase('action', 'remove_all_labels'),
  phrase('action', 'create_task', [
    { name: 'summary', kind: 'text', variables: true },
    { name: 'status', kind: 'column', statuses: ['backlog', 'todo'] },
    { name: 'assignee_ids', kind: 'people', optional: true, quiet: true, prefix: 'prefix.assignees' },
    { name: 'due_in_days', kind: 'number', min: 0, max: 3650, optional: true, quiet: true,
      prefix: 'prefix.due_in' },
    { ...WORKING, name: 'due_working', show: (p) => typeof p.due_in_days === 'number' },
    { name: 'label_ids', kind: 'labels', optional: true, quiet: true, prefix: 'prefix.labels' },
    { name: 'priority', kind: 'priority', optional: true, quiet: true, any: 'any.priority_default',
      prefix: 'prefix.priority' },
    { name: 'template_id', kind: 'template', optional: true, quiet: true, any: 'any.no_checklist',
      prefix: 'prefix.checklist' },
    { name: 'description', kind: 'longText', optional: true, quiet: true, variables: true,
      prefix: 'prefix.description' },
    { name: 'unique', kind: 'choice', choices: [false, true], quietWhen: false, prefix: 'prefix.unique' },
  ], { summary: '', status: 'todo', assignee_ids: [], due_in_days: null, due_working: false,
    label_ids: [], priority: null, template_id: null, description: '', unique: false }),
  phrase('action', 'copy_task', [
    { name: 'summary', kind: 'text', variables: true },
    { name: 'status', kind: 'column', statuses: ['backlog', 'todo'] },
  ], { summary: '{cardname}', status: 'todo' }),
  phrase('action', 'set_due', [
    { name: 'mode', kind: 'choice',
      choices: ['today', 'in_days', 'next_workday', 'end_of_week', 'end_of_month', 'field'] },
    { name: 'days', kind: 'number', min: 0, max: 3650, show: inDays },
    { ...WORKING, show: inDays },
    { name: 'field_id', kind: 'field', fieldUse: 'due_from', show: (p) => p.mode === 'field' },
  ], { mode: 'in_days', days: 1, working: false, field_id: null }),
  phrase('action', 'shift_due', [
    { name: 'days', kind: 'number', min: -3650, max: 3650, nonZero: true },
    WORKING,
  ], { days: 1, working: false }),
  phrase('action', 'clear_due'),
  phrase('action', 'set_start_today'),
  phrase('action', 'clear_start'),
  phrase('action', 'add_checklist', [
    { name: 'title', kind: 'text' },
    { name: 'template_id', kind: 'template', optional: true, any: 'any.template', fmt: 'fmt.template' },
  ], { title: '', template_id: null }),
  phrase('action', 'add_item', [
    { name: 'text', kind: 'text' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.first_checklist', fmt: 'fmt.to_checklist' },
  ], { text: '', checklist_title: null }),
  phrase('action', 'check_item', [
    { name: 'text', kind: 'text' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.in_checklist', fmt: 'fmt.in_checklist' },
  ], { text: '', checklist_title: null }),
  phrase('action', 'uncheck_item', [
    { name: 'text', kind: 'text' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.in_checklist', fmt: 'fmt.in_checklist' },
  ], { text: '', checklist_title: null }),
  phrase('action', 'remove_item', [
    { name: 'text', kind: 'text' },
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.in_checklist', fmt: 'fmt.in_checklist' },
  ], { text: '', checklist_title: null }),
  phrase('action', 'check_all'),
  phrase('action', 'reset_all'),
  phrase('action', 'add_assignee', [{ name: 'user_id', kind: 'person' }], { user_id: null }),
  phrase('action', 'remove_assignee', [{ name: 'user_id', kind: 'person' }], { user_id: null }),
  phrase('action', 'random_assignee', [{ name: 'user_ids', kind: 'people' }], { user_ids: [] }),
  phrase('action', 'round_robin_assignee', [{ name: 'user_ids', kind: 'people' }], { user_ids: [] }),
  phrase('action', 'set_supervisor', [
    { name: 'who', kind: 'choice', choices: ['user', 'actor'] },
    { name: 'user_id', kind: 'person', show: (p) => p.who === 'user' },
  ], { who: 'user', user_id: null }),
  phrase('action', 'join_actor'),
  phrase('action', 'remove_all_assignees'),
  phrase('action', 'watch_actor'),
  phrase('action', 'rename', [{ name: 'summary', kind: 'text', variables: true }], { summary: '{cardname}' }),
  phrase('action', 'set_description', [
    { name: 'mode', kind: 'choice', choices: ['replace', 'append'] },
    { name: 'text', kind: 'longText', variables: true },
  ], { mode: 'append', text: '' }),
  phrase('action', 'comment', [{ name: 'text', kind: 'longText', variables: true }], { text: '' }),
  phrase('action', 'notify', [
    { name: 'user_ids', kind: 'people' },
    { name: 'text', kind: 'longText', variables: true },
  ], { user_ids: [], text: '' }),
  phrase('action', 'set_field', [
    { name: 'field_id', kind: 'field', fieldUse: 'set' },
    { name: 'mode', kind: 'choice', choices: ['value', 'today', 'in_days'] },
    { name: 'value', kind: 'fieldValue', show: (p) => p.mode === 'value' },
    { name: 'days', kind: 'number', min: 0, max: 3650, show: inDays },
    { ...WORKING, show: inDays },
  ], { field_id: null, mode: 'value', value: null, days: 1, working: false }),
  phrase('action', 'clear_field', [{ name: 'field_id', kind: 'field', fieldUse: 'clear' }], { field_id: null }),
  phrase('action', 'increment_field', [
    { name: 'field_id', kind: 'field', fieldUse: 'increment' },
    { name: 'by', kind: 'number', min: -1000000, max: 1000000, nonZero: true },
  ], { field_id: null, by: 1 }),
  phrase('action', 'shift_field_date', [
    { name: 'field_id', kind: 'field', fieldUse: 'shift_date' },
    { name: 'days', kind: 'number', min: -3650, max: 3650, nonZero: true },
    WORKING,
  ], { field_id: null, days: 1, working: false }),
  phrase('action', 'notify_roles', [
    { name: 'roles', kind: 'multiChoice',
      choices: ['assignees', 'supervisor', 'author', 'watchers', 'board_admins'] },
    { name: 'text', kind: 'longText', variables: true },
  ], { roles: ['supervisor'], text: '' }),
  phrase('action', 'set_priority', [{ name: 'value', kind: 'priority' }], { value: 'high' }),
  phrase('action', 'create_subtask', [
    { name: 'summary', kind: 'text', variables: true },
    { name: 'status', kind: 'column', statuses: ['backlog', 'todo'] },
    { name: 'assign', kind: 'choice', choices: ['none', 'same', 'actor'], prefix: 'prefix.assign' },
    { name: 'due_in_days', kind: 'number', min: 0, max: 3650, optional: true, quiet: true,
      prefix: 'prefix.due_in' },
    { ...WORKING, name: 'due_working', show: (p) => typeof p.due_in_days === 'number' },
    { name: 'template_id', kind: 'template', optional: true, quiet: true, any: 'any.no_checklist',
      prefix: 'prefix.checklist' },
  ], { summary: '', status: 'todo', assign: 'same', due_in_days: null, due_working: false,
    template_id: null }),
  phrase('action', 'remove_checklist', [
    { name: 'title', kind: 'text', optional: true, any: 'any.all_checklists', fmt: 'fmt.checklist' },
  ], { title: null }),
  phrase('action', 'remove_checked_items', [
    { name: 'checklist_title', kind: 'text', optional: true, any: 'any.all_checklists_in',
      fmt: 'fmt.in_checklist' },
  ], { checklist_title: null }),
  phrase('action', 'sort_column', [
    { name: 'status', kind: 'column' },
    { name: 'by', kind: 'choice', choices: ['due', 'priority', 'title', 'created', 'field'] },
    { name: 'field_id', kind: 'field', fieldUse: 'sort', show: (p) => p.by === 'field' },
    { name: 'direction', kind: 'choice', choices: ['asc', 'desc'], labelBy: 'by' },
  ], { status: null, by: 'due', field_id: null, direction: 'asc' }),
];

const BY_KEY = new Map(PHRASES.map((spec) => [`${spec.role}.${spec.type}`, spec]));

export function phraseSpec(role: Role, type: string): PhraseSpec | undefined {
  return BY_KEY.get(`${role}.${type}`);
}

export function phrasesOf(role: Role): PhraseSpec[] {
  return PHRASES.filter((spec) => spec.role === role);
}

/** Новый шаг по умолчанию — копия параметров фразы. */
export function newStep(spec: PhraseSpec): Step {
  return JSON.parse(JSON.stringify({ type: spec.type, ...spec.defaults })) as Step;
}

/** Какие типы своего поля подходят к употреблению (`_check_field_use`). */
export function fieldTypesFor(use: Slot['fieldUse']): BoardFieldType[] | null {
  if (use === 'increment') return ['number'];
  if (use === 'shift_date' || use === 'due_from') return ['date'];
  return null;
}

/** Видимые места фразы при этих параметрах. */
export function visibleSlots(spec: PhraseSpec, params: Params): Slot[] {
  return spec.slots.filter((slot) => !slot.show || slot.show(params));
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * Пометка «место надо заполнить заново» живёт на самом шаге — служебный
 * список имён параметров `__required` (волна 4, п.12). Черновик шаблона для
 * доски вычищает чужие ссылки, а там, где пусто — законное значение с другим
 * смыслом («любая метка», «без шаблона»), отличить «выбрали пусто» от
 * «вычистили» может только конструктор. Список на шаге, а не путями: шаги
 * удаляются фильтром и переставляются — пометка едет вместе с объектом шага.
 * Перед отправкой её снимает `stripMarks` (у моделей каталога `extra=forbid`).
 */
export const REQUIRED_MARK = '__required';

/** Имена помеченных мест шага. */
export function marksOf(params: Params): string[] {
  const value = params[REQUIRED_MARK];
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
}

export function isMarked(params: Params, name: string): boolean {
  return marksOf(params).includes(name);
}

/** Шаг без пометки места `name`; опустевший список уходит вместе с ключом. */
export function unmark(step: Step, name: string): Step {
  const rest = marksOf(step).filter((item) => item !== name);
  const next: Step = { ...step };
  if (rest.length) next[REQUIRED_MARK] = rest; else delete next[REQUIRED_MARK];
  return next;
}

function withoutMark(step: Step): Step {
  if (!(REQUIRED_MARK in step)) return step;
  const next: Step = { ...step };
  delete next[REQUIRED_MARK];
  return next;
}

/** Копия черновика без пометок во всех шагах — так он уходит на сервер. */
export function stripMarks<T extends Pick<AutomationDraft, 'trigger' | 'conditions' | 'actions'>>(draft: T): T {
  return {
    ...draft,
    trigger: withoutMark(draft.trigger),
    conditions: draft.conditions.map(withoutMark),
    actions: draft.actions.map(withoutMark),
  };
}

function mark(step: Step, name: string): Step {
  const names = marksOf(step);
  return names.includes(name) ? step : { ...step, [REQUIRED_MARK]: [...names, name] };
}

/**
 * Строки `removed` с `required: true` → пометки на шагах черновика, сразу при
 * загрузке: пути `removed` верны только для черновика, каким его отдал сервер.
 * `required: false` (из списка убрали не всех) место не держит.
 */
export function marksFromRemoved<T extends Pick<AutomationDraft, 'trigger' | 'conditions' | 'actions'>>(
  draft: T, removed: readonly RemovedRef[],
): T {
  let { trigger } = draft;
  const conditions = [...draft.conditions];
  const actions = [...draft.actions];
  for (const row of removed) {
    if (!row.required) continue;
    const parts = row.path.split('.');
    if (parts[0] === 'trigger' && parts.length === 2) {
      trigger = mark(trigger, parts[1]);
    } else if ((parts[0] === 'conditions' || parts[0] === 'actions') && parts.length === 3) {
      const list = parts[0] === 'conditions' ? conditions : actions;
      const index = Number(parts[1]);
      if (Number.isInteger(index) && list[index]) list[index] = mark(list[index], parts[2]);
    }
  }
  return { ...draft, trigger, conditions, actions };
}

/** Обязательные видимые места без значения — шаг ещё не дописан. Помеченное
 * место (`__required`) обязательно, даже если у слота `optional`. */
export function missingSlots(spec: PhraseSpec, params: Params): Slot[] {
  const marked = new Set(marksOf(params));
  return visibleSlots(spec, params).filter((slot) => {
    if (marked.has(slot.name)) return isEmpty(params[slot.name]);
    if (slot.optional || slot.kind === 'choice' || slot.kind === 'scope') return false;
    if (slot.kind === 'dueOffset') return false;
    if (slot.kind === 'fieldOp') return isEmpty(params[slot.name]);
    if (slot.kind === 'number') {
      const value = params[slot.name];
      return typeof value !== 'number' || Number.isNaN(value) || (slot.nonZero === true && value === 0);
    }
    if (slot.kind === 'fieldValue') return params[slot.name] === null || params[slot.name] === undefined
      || params[slot.name] === '';
    return isEmpty(params[slot.name]);
  });
}

/** Роль шага триггера по виду автоматизации. */
export function triggerRole(kind: AutomationKind): Role {
  return kind === 'rule' ? 'trigger' : 'kind';
}

/** Группы условий для поиска в конструкторе (этап S5c): у каталога сервера
 * групп условий нет. Новое условие без группы ловит `phrases.test.ts`. */
export const CONDITION_GROUPS: Record<string, string> = {
  in_column: 'column', in_column_for: 'column', idle_for: 'column',
  has_label: 'labels',
  assigned: 'people', actor: 'people', actor_role: 'people',
  has_due: 'dates', due_window: 'dates', has_start: 'dates',
  checklists_complete: 'checklists', checklists_incomplete: 'checklists', has_checklist: 'checklists',
  title: 'content', description: 'content',
  field: 'fields', fields_filled: 'fields', priority: 'fields',
  has_open_subtasks: 'tasks',
};
