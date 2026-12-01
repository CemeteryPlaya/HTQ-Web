/**
 * Автоматизация досок (этапы S4–S5): триггер → условия → действия.
 * Шаг — `{type, …параметры}` по каталогу `GET automation/catalog`; проверку
 * при сохранении делает сервер (`services/automation/catalog.py`).
 */
import type { BoardFieldType, TaskStatus } from '@/types/tasks';

export type AutomationKind = 'rule' | 'card_button' | 'board_button' | 'due' | 'schedule';

/** Шаг автоматизации: триггер, условие или действие. */
export interface Step {
  type: string;
  [param: string]: unknown;
}

export interface Automation {
  id: number;
  board_kind: 'department' | 'project';
  board_id: number;
  kind: AutomationKind;
  name: string;
  icon: string;
  trigger: Step;
  conditions: Step[];
  actions: Step[];
  enabled: boolean;
  position: string;
  /** Автоматизация шаблона «Процесс задач HTQ» — повторное применение её восстановит. */
  preset_key: string | null;
  next_run_at: string | null;
  /** Сломана: то, на что она ссылается, удалили (спецификация логики §10). */
  broken_reason: string | null;
  activated_at: string | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface AutomationDraft {
  kind: AutomationKind;
  name: string;
  icon: string;
  trigger: Step;
  conditions: Step[];
  actions: Step[];
  enabled: boolean;
}

export interface AutomationPatch extends Partial<Omit<AutomationDraft, 'kind'>> {
  before_id?: number | null;
  after_id?: number | null;
}

export interface CatalogEntry {
  type: string;
  group?: string;
  schema: unknown;
}

export interface FieldOps {
  trigger: string[];
  condition: string[];
  actions: string[];
}

export interface AutomationCatalog {
  triggers: CatalogEntry[];
  kinds: Record<string, unknown>;
  conditions: CatalogEntry[];
  actions: CatalogEntry[];
  board_actions: string[];
  move_triggers: string[];
  transitions: Record<TaskStatus, TaskStatus[]>;
  field_ops: Record<string, FieldOps>;
  param_kinds: Record<string, string>;
  variables: string[];
  limits: {
    conditions: number;
    actions: number;
    people: number;
    automations: number;
    chain_depth: number;
    chain_actions: number;
    chain_created: number;
    cards_per_run: number;
  };
}

/** Строка журнала запусков (спецификация логики §13). `changed` — история
 * настроек (`event`: created, updated, deleted; поломка — `details.broken`). */
export type RunStatus = 'ok' | 'no_match' | 'failed' | 'blocked' | 'limited' | 'skipped' | 'changed';

export interface AutomationRun {
  id: number;
  rule_id: number | null;
  rule_name: string | null;
  task: { id: number; key: string; summary: string } | null;
  event: string;
  status: RunStatus;
  actor_id: number | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface RunsPage {
  items: AutomationRun[];
  next_before: number | null;
}

/** «Рекомендация» (решение L-04): кнопка из моих повторяющихся действий. */
export interface Suggestion {
  key: string;
  name: string;
  icon: string;
  actions: Step[];
  count: number;
  last_at: string;
}

export interface SuggestionsPayload {
  items: Suggestion[];
  /** «Добавить» — администратору доски. */
  can_add: boolean;
}

/** Отчёт шаблона процесса (K-40): что заведено, что уже было, что вернётся. */
export interface PresetReport {
  dry_run: boolean;
  fields: { created: string[]; kept: string[] };
  labels: { created: string[]; kept: string[] };
  templates: { created: string[]; kept: string[] };
  automations: { created: string[]; updated: string[]; unchanged: string[] };
}

/** Итог кнопки доски: над колонкой — сколько карточек обработано и пропущено
 * (их нажавший вести не вправе). */
export interface BoardButtonResult {
  status: string;
  cards: number;
  done: number;
  skipped: number;
}

/* ── Шаблоны автоматизации (волна 4, п.12) ─────────────────────────────── */

/** Вид ссылки, которую черновик для доски убрал как чужую. */
export type RemovedRefKind = 'user' | 'label' | 'field' | 'option' | 'template';

/**
 * Строка `removed` черновика: что убрано и откуда. `path` — `trigger.<п>`,
 * `conditions.<i>.<п>` или `actions.<i>.<п>` черновика, каким его отдал
 * сервер; `required` — место надо заполнить заново (одиночное стало пустым
 * или список опустел). Конструктор переводит такие строки в пометки на самих
 * шагах (`__required`) сразу при загрузке и дальше путями не пользуется.
 */
export interface RemovedRef {
  path: string;
  ref: RemovedRefKind;
  id: number | string;
  required: boolean;
}

/** Снимок имён для превью шаблона: доски-источника получатель может не видеть. */
export interface RefNames {
  fields: Record<string, { name: string; type: BoardFieldType; options: Array<{ id: string; name: string }> }>;
  templates: Record<string, string>;
}

/** Личный шаблон автоматизации («Мои шаблоны»). Хеш ссылки не отдаётся. */
export interface AutomationTemplate {
  id: number;
  name: string;
  kind: AutomationKind;
  icon: string;
  trigger: Step;
  conditions: Step[];
  actions: Step[];
  ref_names: RefNames;
  source_rule_id: number | null;
  shared: boolean;
  shared_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Шаблон по общей ссылке (`automation-templates/shared/<token>`). */
export interface SharedTemplate {
  name: string;
  kind: AutomationKind;
  icon: string;
  trigger: Step;
  conditions: Step[];
  actions: Step[];
  ref_names: RefNames;
  /** `null` — имя автора не разрешилось (учётка удалена или `users` недоступен). */
  owner_name: string | null;
  is_own: boolean;
}

/** Черновик шаблона для доски: чужие ссылки вычищены, в базу ничего не пишется. */
export interface TemplateDraft {
  kind: AutomationKind;
  name: string;
  icon: string;
  trigger: Step;
  conditions: Step[];
  actions: Step[];
  enabled: boolean;
  removed: RemovedRef[];
}
