/**
 * Автоматизация досок (этапы S4–S5): триггер → условия → действия.
 * Шаг — `{type, …параметры}` по каталогу `GET automation/catalog`; проверку
 * при сохранении делает сервер (`services/automation/catalog.py`).
 */
import type { TaskStatus } from '@/types/tasks';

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

/** Итог кнопки доски: над колонкой — сколько карточек обработано и пропущено
 * (их нажавший вести не вправе). */
export interface BoardButtonResult {
  status: string;
  cards: number;
  done: number;
  skipped: number;
}
