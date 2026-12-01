/**
 * «Ежедневные отчёты» в окне карточки (волна 4, п.13; спека §2.5 п.1–3,
 * AC-1…AC-5): блок стоит после «Описания» у любой задачи, право отчитаться —
 * `task.can.soft_edit` с сервера, а не зеркало `canReportOnTask`; запись
 * отчёта перечитывает карточку, списки досок и ленту (`invalidateCard`).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { Task, TaskVolume } from '@/types/tasks';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const tasksApi = vi.hoisted(() => ({
  fetchTask: vi.fn(), updateTask: vi.fn(), updateTaskAssignees: vi.fn(),
  updateTaskSupervisor: vi.fn(), watchTask: vi.fn(), unwatchTask: vi.fn(),
  addTaskComment: vi.fn(), fetchLabels: vi.fn(), createLabel: vi.fn(),
  fetchTaskDailyReports: vi.fn(), fetchVolumeTypes: vi.fn(), fetchTaskVolumes: vi.fn(),
  setTaskVolumes: vi.fn(), createDailyReport: vi.fn(), updateDailyReport: vi.fn(),
  deleteDailyReport: vi.fn(), fetchDailyReportRevisions: vi.fn(),
}));
vi.mock('@/api/tasks', () => tasksApi);

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({ activeProfile: { id: '7' }, isLoggedIn: true }),
}));
type Permissions = { atLeast: (module: string, level: string) => boolean; can: () => boolean };
const permissions = vi.hoisted(() => vi.fn((): Permissions => ({ atLeast: () => false, can: () => false })));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => permissions() }));

import { CardModal } from '../CardModal';

const VOLUME = {
  id: 1, task_id: 5, volume_type_id: 3, volume_type_name: 'Кладка', unit: 'sq_meter',
  planned_quantity: 100, completed_quantity: 40,
} as TaskVolume;

/** Задача, где я (7) не участник: зеркало `canReportOnTask` меня не пускает. */
function task(over: Partial<Task> = {}): Task {
  return {
    id: 5, key: 'T-5', summary: 'Кладка стен', description: '', task_type: 'task',
    priority: 'medium', status: 'in_progress', progress_percent: 0, reporter: 1,
    assignee: null, supervisor: null, department: 2, project: null, roadmap: null, site: null,
    site_block: null, contractor: null, contractor_worker: null, parent: null, labels: [],
    assignees: [], watchers: [], due_date: null, start_date: null, completed_at: null,
    created_at: '2026-10-20T09:00:00Z', updated_at: '2026-10-20T09:00:00Z',
    can: { full_edit: false, soft_edit: true, comment: true, request_access: [], decide_access: false },
    checklists: [], pending_access_requests: 0, volumes: [VOLUME],
    ...over,
  } as Task;
}

const ASK_LEAD = 'У задачи нет объёмов работ — попросите руководителя задачи добавить их';
const EMPTY_EDITABLE = 'Задайте плановый объём — тогда отчёт можно подавать в штуках, а не только процентом.';

function renderModal() {
  return renderWithProviders(
    <CardModal taskId={5} columns={[]} onClose={vi.fn()} onMove={vi.fn()} />,
  );
}

/** Заголовок блока «Ежедневные отчёты» в окне (окно отчёта ещё закрыто). */
const block = () => screen.findByText('Ежедневные отчёты');

const reportButton = () => screen.getByRole('button', { name: /Отчитаться/ });

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue({ atLeast: () => false, can: () => false });
  api.get.mockImplementation((url: string) => {
    if (url.endsWith('/feed')) return Promise.resolve({ data: { items: [], next_before: null } });
    if (url.endsWith('/access-requests')) return Promise.resolve({ data: [] });
    return Promise.resolve({ data: {} });
  });
  api.post.mockResolvedValue({ data: {} });
  tasksApi.fetchLabels.mockResolvedValue([]);
  tasksApi.fetchTaskDailyReports.mockResolvedValue([]);
  tasksApi.fetchVolumeTypes.mockResolvedValue([]);
  tasksApi.fetchTaskVolumes.mockResolvedValue([VOLUME]);
});

describe('CardModal — ежедневный отчёт', () => {
  it('с объёмами и can.soft_edit — блок и активная «Отчитаться», клик открывает окно этой задачи', async () => {
    tasksApi.fetchTask.mockResolvedValue(task());
    renderModal();
    await block();
    expect(screen.getByText('Кладка')).toBeInTheDocument();
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
    expect(reportButton()).toBeEnabled();

    await userEvent.click(reportButton());
    const dialog = await screen.findByRole('dialog', { name: /Ежедневные отчёты\s*— T-5/ });
    expect(within(dialog).getByText('Новый отчёт')).toBeInTheDocument();
    await waitFor(() => expect(tasksApi.fetchTaskVolumes).toHaveBeenCalledWith(5));
  });

  it('глава отдела (зеркало не пускает), soft_edit true — кнопка активна', async () => {
    // reporter 1, исполнителей и супервайзера нет — по зеркалу я не участник.
    tasksApi.fetchTask.mockResolvedValue(task());
    renderModal();
    await block();
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
    expect(reportButton()).toBeEnabled();
    expect(reportButton()).not.toHaveAttribute('title');
  });

  it('исполнитель по зеркалу, soft_edit false — кнопка выключена', async () => {
    tasksApi.fetchTask.mockResolvedValue(task({
      assignee: 7,
      assignees: [{ user_id: 7, role: 'primary', name: 'Иван Петров', avatar_url: null }],
      can: { full_edit: false, soft_edit: false, comment: true, request_access: [], decide_access: false },
    }));
    renderModal();
    await block();
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
    expect(reportButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Плановый объём работ/ })).not.toBeInTheDocument();
  });

  it('без объёмов — редактор у вправе, подсказка у не вправе', async () => {
    tasksApi.fetchTask.mockResolvedValue(task({ volumes: [] }));
    const first = renderModal();
    expect(await screen.findByText(EMPTY_EDITABLE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Добавить вид работ/ })).toBeInTheDocument();
    expect(screen.queryByText(ASK_LEAD)).not.toBeInTheDocument();
    await waitFor(() => expect(tasksApi.fetchVolumeTypes).toHaveBeenCalledWith({ active_only: true }));
    first.unmount();

    tasksApi.fetchTask.mockResolvedValue(task({
      volumes: [],
      can: { full_edit: false, soft_edit: false, comment: true, request_access: [], decide_access: false },
    }));
    renderModal();
    expect(await screen.findByText(ASK_LEAD)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_EDITABLE)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Добавить вид работ/ })).not.toBeInTheDocument();
    await waitFor(() => expect(tasksApi.fetchTaskDailyReports).toHaveBeenCalledWith(5));
  });

  it('запись отчёта → invalidateCard этой задачи', async () => {
    tasksApi.fetchTask.mockResolvedValue(task());
    tasksApi.createDailyReport.mockResolvedValue({ id: 50 });
    const { queryClient } = renderModal();
    queryClient.setQueryData(['tasks', 'board', 'department', 2], { columns: [] });
    queryClient.setQueryData(['hr-tasks', {}], []);
    await block();
    await waitFor(() => expect(tasksApi.fetchTask).toHaveBeenCalledTimes(1));

    await userEvent.click(reportButton());
    const dialog = await screen.findByRole('dialog', { name: /Ежедневные отчёты\s*— T-5/ });
    await waitFor(() => expect(tasksApi.fetchTaskVolumes).toHaveBeenCalledWith(5));
    const [quantity] = within(dialog).getAllByRole('spinbutton');
    await userEvent.type(quantity, '12');
    await userEvent.click(within(dialog).getByRole('button', { name: /Добавить отчёт/ }));

    await waitFor(() => expect(tasksApi.createDailyReport).toHaveBeenCalledWith(5, expect.objectContaining({ quantity: 12 })));
    await waitFor(() => expect(queryClient.getQueryState(['tasks', 'board', 'department', 2])?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(['hr-tasks', {}])?.isInvalidated).toBe(true);
    // Карточка перечитана — второй запрос задачи.
    await waitFor(() => expect(tasksApi.fetchTask).toHaveBeenCalledTimes(2));
  });
});
