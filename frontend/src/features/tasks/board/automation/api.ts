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
  Automation, AutomationCatalog, AutomationDraft, AutomationKind, AutomationPatch, AutomationTemplate,
  BoardButtonResult, PresetReport, RunsPage, SharedTemplate, SuggestionsPayload, TemplateDraft,
} from './types';

const path = (suffix: string) => apiPath('tasks', suffix);

/** Ключ доски для черновика шаблона — строкой `department:<id>|project:<id>`,
 * как у `key` экрана автоматизации. Личной доски у страницы нет — `personal`
 * не шлётся никогда. */
export const boardParam = (key: SharedBoardKey) => `${key.kind}:${key.id}`;

/**
 * Шаблоны автоматизации (волна 4, п.12): «Мои шаблоны», ссылка коллеге и
 * черновик для доски. Сырой токен ссылки живёт только в адресе страницы и в
 * пути запроса — в хранилище браузера и в консоль он не попадает.
 */
const templatesApi = {
  list: async (): Promise<AutomationTemplate[]> =>
    (await api.get<AutomationTemplate[]>(path('automation-templates'))).data,

  /** Личная копия правила: администратором доски быть не нужно. */
  fromRule: async (ruleId: number, name?: string): Promise<AutomationTemplate> =>
    (await api.post<AutomationTemplate>(path(`boards/automation/${ruleId}/to-template`),
      name ? { name } : {})).data,

  remove: async (id: number): Promise<void> => {
    await api.delete(path(`automation-templates/${id}`));
  },

  /** Новая ссылка закрывает прежнюю; сервер отдаёт только относительный `path`. */
  share: async (id: number): Promise<{ path: string }> =>
    (await api.post<{ path: string }>(path(`automation-templates/${id}/share`))).data,

  unshare: async (id: number): Promise<void> => {
    await api.delete(path(`automation-templates/${id}/share`));
  },

  shared: async (token: string): Promise<SharedTemplate> =>
    (await api.get<SharedTemplate>(path(`automation-templates/shared/${token}`))).data,

  copyShared: async (token: string): Promise<AutomationTemplate> =>
    (await api.post<AutomationTemplate>(path(`automation-templates/shared/${token}/copy`))).data,

  /** Черновик для доски: чужие ссылки вычищены, `removed` — что убрано. */
  draft: async (id: number, key: SharedBoardKey): Promise<TemplateDraft> =>
    (await api.get<TemplateDraft>(path(`automation-templates/${id}/draft`),
      { params: { board: boardParam(key) } })).data,
};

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

  templates: templatesApi,
};

export const automationKeys = {
  catalog: () => ['tasks', 'automation', 'catalog'] as const,
  board: (key: SharedBoardKey) => ['tasks', 'automation', key.kind, key.id] as const,
  runs: (key: SharedBoardKey, filters: { rule?: number; problems?: boolean }) =>
    ['tasks', 'automation-runs', key.kind, key.id, filters.rule ?? null, Boolean(filters.problems)] as const,
  runsPrefix: (key: SharedBoardKey) => ['tasks', 'automation-runs', key.kind, key.id] as const,
  suggestions: (key: SharedBoardKey) => ['tasks', 'automation-suggestions', key.kind, key.id] as const,
  templates: () => ['tasks', 'automation-templates'] as const,
  sharedTemplate: (token: string) => ['tasks', 'automation-template-shared', token] as const,
};
