/**
 * Готовые сценарии автоматизации (этап S5c, решение U-04): типовые правила,
 * кнопки и команды в один клик. Сценарий собирает черновик по справочникам
 * доски (метка «Просрочено», первый шаблон чек-листа) и открывается в
 * конструкторе — администратор проверяет и сохраняет. Чего на доске нет,
 * то остаётся пустым и подсвечено.
 */
import type { TFunction } from 'i18next';

import { newStep, phraseSpec, type Params, type Role } from './phrases';
import type { AutomationRefs } from './refs';
import type { AutomationDraft, AutomationKind, Step } from './types';

const K = 'tasks.automation.recipes';

export interface Recipe {
  id: string;
  kind: AutomationKind;
  icon: string;
  build: (refs: AutomationRefs, t: TFunction) => Pick<AutomationDraft, 'trigger' | 'conditions' | 'actions'>;
}

/** Шаг со значениями фразы по умолчанию и своими поверх. */
function step(role: Role, type: string, params: Params = {}): Step {
  const spec = phraseSpec(role, type);
  return { ...(spec ? newStep(spec) : { type }), ...params } as Step;
}

function labelId(refs: AutomationRefs, name: string): number | null {
  return refs.labels.find((label) => label.name.trim().toLowerCase() === name.toLowerCase())?.id ?? null;
}

const OVERDUE = 'Просрочено';
const text = (t: TFunction, key: string) => t(`${K}.texts.${key}`);

export const RECIPES: readonly Recipe[] = [
  // ── правила ──
  {
    id: 'done_unmark_overdue', kind: 'rule', icon: 'tag',
    build: (refs) => ({
      trigger: step('trigger', 'completed'), conditions: [],
      actions: [step('action', 'remove_label', { label_id: labelId(refs, OVERDUE) })],
    }),
  },
  {
    id: 'new_task_checklist', kind: 'rule', icon: 'list-checks',
    build: (refs, t) => {
      const template = refs.templates[0];
      return {
        trigger: step('trigger', 'card_created'), conditions: [],
        actions: [step('action', 'add_checklist', {
          title: template?.title ?? text(t, 'checklist'), template_id: template?.id ?? null,
        })],
      };
    },
  },
  {
    id: 'assigned_to_todo', kind: 'rule', icon: 'arrow-right',
    build: () => ({
      trigger: step('trigger', 'assignee_added'),
      conditions: [step('condition', 'in_column', { status: 'backlog' })],
      actions: [step('action', 'move', { status: 'todo', position: 'bottom' })],
    }),
  },
  {
    id: 'critical_notify', kind: 'rule', icon: 'bell',
    build: (_refs, t) => ({
      trigger: step('trigger', 'priority_changed', { to: 'critical' }), conditions: [],
      actions: [step('action', 'notify_roles', {
        roles: ['supervisor', 'board_admins'], text: text(t, 'critical'),
      })],
    }),
  },
  {
    id: 'done_check', kind: 'rule', icon: 'circle-check',
    build: (_refs, t) => ({
      trigger: step('trigger', 'completed'), conditions: [],
      actions: [step('action', 'notify_roles', { roles: ['author', 'supervisor'], text: text(t, 'done') })],
    }),
  },
  // ── кнопки на карточке ──
  {
    id: 'take', kind: 'card_button', icon: 'arrow-right',
    build: () => ({
      trigger: { type: 'card_button' },
      conditions: [step('condition', 'in_column', { status: 'todo' })],
      actions: [step('action', 'move', { status: 'in_progress', position: 'top' }),
        step('action', 'join_actor'), step('action', 'set_start_today')],
    }),
  },
  {
    id: 'submit', kind: 'card_button', icon: 'circle-check',
    build: () => ({
      trigger: { type: 'card_button' },
      conditions: [step('condition', 'in_column', { status: 'in_progress' })],
      actions: [step('action', 'complete')],
    }),
  },
  {
    id: 'split', kind: 'card_button', icon: 'list-checks',
    build: (_refs, t) => ({
      trigger: { type: 'card_button' }, conditions: [],
      actions: [step('action', 'create_subtask', { summary: text(t, 'part'), assign: 'same' })],
    }),
  },
  // ── кнопки на доске ──
  {
    id: 'sort_priority', kind: 'board_button', icon: 'flag',
    build: () => ({
      trigger: { type: 'board_button', cards: null }, conditions: [],
      // По возрастанию — критические сверху (порядок приоритетов сервера).
      actions: [step('action', 'sort_column', { status: 'todo', by: 'priority', direction: 'asc' })],
    }),
  },
  // ── по сроку ──
  {
    id: 'due_tomorrow', kind: 'due', icon: 'calendar-clock',
    build: (_refs, t) => ({
      trigger: { type: 'due', offset_days: -1, working: true }, conditions: [],
      actions: [step('action', 'comment', { text: text(t, 'tomorrow') })],
    }),
  },
  {
    id: 'overdue_label', kind: 'due', icon: 'tag',
    build: (refs, t) => ({
      trigger: { type: 'due', offset_days: 1, working: false },
      conditions: [step('condition', 'due_window', { window: 'overdue' })],
      actions: [step('action', 'add_label', { label_id: labelId(refs, OVERDUE) }),
        step('action', 'comment', { text: text(t, 'overdue') })],
    }),
  },
  {
    id: 'overdue_escalation', kind: 'due', icon: 'bell',
    build: (_refs, t) => ({
      trigger: { type: 'due', offset_days: 3, working: true }, conditions: [],
      actions: [step('action', 'notify_roles', {
        roles: ['supervisor', 'board_admins'], text: text(t, 'escalation'),
      })],
    }),
  },
  // ── по расписанию ──
  {
    id: 'weekly_report', kind: 'schedule', icon: 'calendar',
    build: (_refs, t) => ({
      trigger: { type: 'schedule', freq: 'weekly', weekdays: [1], day_of_month: null, time: '09:00', cards: null },
      conditions: [],
      actions: [step('action', 'create_task', { summary: text(t, 'report'), unique: true })],
    }),
  },
  {
    id: 'stuck_blocked', kind: 'schedule', icon: 'clock',
    build: (_refs, t) => ({
      trigger: { type: 'schedule', freq: 'weekdays', weekdays: [], day_of_month: null, time: '09:00',
        cards: { status: 'blocked' } },
      conditions: [step('condition', 'in_column_for', { days: 5, working: true })],
      actions: [step('action', 'notify_roles', { roles: ['supervisor'], text: text(t, 'stuck') })],
    }),
  },
  {
    id: 'daily_sort', kind: 'schedule', icon: 'rotate-ccw',
    build: () => ({
      trigger: { type: 'schedule', freq: 'daily', weekdays: [], day_of_month: null, time: '08:30', cards: null },
      conditions: [],
      actions: [step('action', 'sort_column', { status: 'todo', by: 'due', direction: 'asc' })],
    }),
  },
];

export function recipeById(id: string | null | undefined): Recipe | undefined {
  return id ? RECIPES.find((recipe) => recipe.id === id) : undefined;
}

export const recipeName = (t: TFunction, recipe: Recipe) => t(`${K}.${recipe.id}.name`);
export const recipeAbout = (t: TFunction, recipe: Recipe) => t(`${K}.${recipe.id}.about`);
