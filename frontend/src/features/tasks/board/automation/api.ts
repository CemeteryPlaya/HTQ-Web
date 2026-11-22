/**
 * Клиент автоматизации досок (`/api/tasks/v1/automation/*`,
 * `boards/…/automation`, кнопки). Права решает сервер: правит администратор
 * доски (403), невидимая доска — 404.
 */
import api from '@/api/client';
import { apiPath } from '@/api/endpoints';

import { boardPath } from '../api';
import type { PersonOption } from '../card/types';
import type { SharedBoardKey } from '../types';
import type {
  Automation, AutomationCatalog, AutomationDraft, AutomationKind, AutomationPatch,
  BoardButtonResult, PresetReport, RunsPage, SuggestionsPayload,
} from './types';

const path = (suffix: string) => apiPath('tasks', suffix);

export const automationApi = {
  catalog: async (): Promise<AutomationCatalog> =>
    (await api.get<AutomationCatalog>(path('automation/catalog'))).data,

  list: async (key: SharedBoardKey, kind?: AutomationKind): Promise<Automation[]> =>
    (await api.get<Automation[]>(path(`${boardPath(key)}/automation`),
      { params: kind ? { kind } : {} })).data,

  create: async (key: SharedBoardKey, body: AutomationDraft): Promise<Automation> =>
    (await api.post<Automation>(path(`${boardPath(key)}/automation`), body)).data,

  update: async (id: number, body: AutomationPatch): Promise<Automation> =>
    (await api.patch<Automation>(path(`boards/automation/${id}`), body)).data,

  remove: async (id: number): Promise<void> => {
    await api.delete(path(`boards/automation/${id}`));
  },

  /** Копия приходит выключенной: две одинаковые включённые делали бы всё дважды. */
  copy: async (id: number): Promise<Automation> =>
    (await api.post<Automation>(path(`boards/automation/${id}/copy`))).data,

  pressCard: async (taskId: number, ruleId: number): Promise<{ status: string }> =>
    (await api.post<{ status: string }>(path(`tasks/${taskId}/buttons/${ruleId}`))).data,

  pressBoard: async (key: SharedBoardKey, ruleId: number): Promise<BoardButtonResult> =>
    (await api.post<BoardButtonResult>(path(`${boardPath(key)}/buttons/${ruleId}`))).data,

  /** Имена уже выбранных людей; ушедших из компании в ответе нет. */
  people: async (ids: number[]): Promise<PersonOption[]> =>
    (await api.get<PersonOption[]>(path('people'), { params: { ids: ids.join(',') } })).data,

  /** Журнал запусков доски — администратору доски (403 иначе). */
  runs: async (key: SharedBoardKey, params: { rule?: number; problems?: boolean; before?: number | null }):
    Promise<RunsPage> => {
    const query: Record<string, string> = {};
    if (params.rule) query.rule = String(params.rule);
    if (params.problems) query.problems = '1';
    if (params.before) query.before = String(params.before);
    return (await api.get<RunsPage>(path(`${boardPath(key)}/automation/runs`), { params: query })).data;
  },

  suggestions: async (key: SharedBoardKey): Promise<SuggestionsPayload> =>
    (await api.get<SuggestionsPayload>(path(`${boardPath(key)}/automation/suggestions`))).data,

  dismissSuggestion: async (key: SharedBoardKey, suggestion: string): Promise<void> => {
    await api.post(path(`${boardPath(key)}/automation/suggestions/dismiss`), { key: suggestion });
  },

  /** Шаблон «Процесс задач HTQ»; `dryRun` — тот же отчёт без записи. */
  applyPreset: async (key: SharedBoardKey, dryRun: boolean): Promise<PresetReport> =>
    (await api.post<PresetReport>(path(`${boardPath(key)}/preset`),
      { preset: 'htq_process', dry_run: dryRun })).data,
};

export const automationKeys = {
  catalog: () => ['tasks', 'automation', 'catalog'] as const,
  board: (key: SharedBoardKey) => ['tasks', 'automation', key.kind, key.id] as const,
  runs: (key: SharedBoardKey, filters: { rule?: number; problems?: boolean }) =>
    ['tasks', 'automation-runs', key.kind, key.id, filters.rule ?? null, Boolean(filters.problems)] as const,
  runsPrefix: (key: SharedBoardKey) => ['tasks', 'automation-runs', key.kind, key.id] as const,
  suggestions: (key: SharedBoardKey) => ['tasks', 'automation-suggestions', key.kind, key.id] as const,
};
