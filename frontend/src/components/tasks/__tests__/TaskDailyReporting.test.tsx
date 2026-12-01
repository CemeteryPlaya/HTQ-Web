/**
 * Блок «Ежедневные отчёты» сам по себе (волна 4, п.13; спека §2.5 п.1–2,
 * AC-2…AC-4, AC-6): необязательный `mayReport` заменяет зеркало
 * `canReportOnTask` — в окне карточки право приходит с сервера
 * (`task.can.soft_edit`); без пропа (полные страницы задачи) — как было.
 */
import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { Task, TaskVolume } from '@/types/tasks';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const tasksApi = vi.hoisted(() => ({
  fetchTaskDailyReports: vi.fn(), fetchVolumeTypes: vi.fn(), setTaskVolumes: vi.fn(),
  createDailyReport: vi.fn(), updateDailyReport: vi.fn(), deleteDailyReport: vi.fn(),
  fetchDailyReportRevisions: vi.fn(), fetchTaskVolumes: vi.fn(),
}));
vi.mock('@/api/tasks', () => tasksApi);

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

type Permissions = { atLeast: (module: string, level: string) => boolean; can: () => boolean };
const permissions = vi.hoisted(() => vi.fn((): Permissions => ({ atLeast: () => false, can: () => false })));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => permissions() }));
vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({ activeProfile: { id: '7' }, isLoggedIn: true }),
}));

import { TaskDailyReporting } from '../TaskDailyReporting';

const VOLUME: TaskVolume = {
  id: 1, task_id: 5, volume_type_id: 3, volume_type_name: 'Кладка', unit: 'sq_meter',
  planned_quantity: 100, completed_quantity: 40,
} as TaskVolume;

function task(over: Partial<Task> = {}): Task {
  return {
    id: 5, key: 'T-5', summary: 'Кладка стен', status: 'in_progress',
    reporter: 1, assignee: null, supervisor: null, assignees: [], delegates: [],
    volumes: [VOLUME],
    ...over,
  } as unknown as Task;
}

const ASK_LEAD = 'У задачи нет объёмов работ — попросите руководителя задачи добавить их';
const EMPTY_OLD = 'Плановый объём не задан — отчитываться в штуках по этой задаче нельзя.';
const EMPTY_EDITABLE = 'Задайте плановый объём — тогда отчёт можно подавать в штуках, а не только процентом.';

function renderBlock(props: { task: Task; mayReport?: boolean }) {
  return renderWithProviders(<TaskDailyReporting onChanged={vi.fn()} {...props} />);
}

const reportButton = () => screen.getByRole('button', { name: /Отчитаться/ });

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue({ atLeast: () => false, can: () => false });
  api.get.mockResolvedValue({ data: {} });
  tasksApi.fetchTaskDailyReports.mockResolvedValue([]);
  tasksApi.fetchVolumeTypes.mockResolvedValue([]);
  tasksApi.fetchTaskVolumes.mockResolvedValue([]);
});

describe('TaskDailyReporting', () => {
  it('без mayReport — право по canReportOnTask, текст «Плановый объём не задан…», «попросите руководителя» нет', async () => {
    // Не участник (зеркало не пускает), объёмов нет — прежний текст.
    renderBlock({ task: task({ volumes: [] }) });
    expect(await screen.findByText(EMPTY_OLD)).toBeInTheDocument();
    expect(screen.queryByText(ASK_LEAD)).not.toBeInTheDocument();
    expect(reportButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Плановый объём работ/ })).not.toBeInTheDocument();
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
  });

  it('без mayReport исполнитель по зеркалу — кнопка активна', async () => {
    renderBlock({ task: task({ assignee: 7 }) });
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
    expect(reportButton()).toBeEnabled();
  });

  it('mayReport=true у не участника — «Отчитаться» активна', async () => {
    renderBlock({ task: task(), mayReport: true });
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
    expect(reportButton()).toBeEnabled();
    expect(screen.getByRole('button', { name: /Плановый объём работ/ })).toBeInTheDocument();
  });

  it('mayReport=false у исполнителя по зеркалу — кнопка выключена, редактора нет', async () => {
    renderBlock({ task: task({ assignee: 7 }), mayReport: false });
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
    expect(reportButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Плановый объём работ/ })).not.toBeInTheDocument();
  });

  it('без объёмов: mayReport=true — редактор и «Задайте плановый объём…»; false — «попросите руководителя», редактора нет', async () => {
    const { unmount } = renderBlock({ task: task({ volumes: [] }), mayReport: true });
    expect(await screen.findByText(EMPTY_EDITABLE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Добавить вид работ/ })).toBeInTheDocument();
    expect(screen.queryByText(ASK_LEAD)).not.toBeInTheDocument();
    await waitFor(() => expect(tasksApi.fetchVolumeTypes).toHaveBeenCalledWith({ active_only: true }));
    unmount();

    renderBlock({ task: task({ volumes: [], assignee: 7 }), mayReport: false });
    expect(await screen.findByText(ASK_LEAD)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_OLD)).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY_EDITABLE)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Добавить вид работ/ })).not.toBeInTheDocument();
    expect(reportButton()).toBeDisabled();
  });
});
