/**
 * `/tasks/project-daily` — вкладки «Численность | Выработка» (волна 4, п.13;
 * спека §2.5 п.6, AC-12…AC-15): «Выработка» — отчёты задач проекта за период
 * «с — по» (не больше 93 дней включительно, как на сервере — У-2), группы
 * «объект» → «блок», ключ задачи — ссылка на карточку только при `task_visible`.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { ProjectDailyReportRow } from '@/types/tasks';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/tasks/TasksLayout', () => ({
  TasksLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const tasksApi = vi.hoisted(() => ({
  fetchStaffReportProjects: vi.fn(), fetchProjectStaffBoard: vi.fn(), fetchProjectStaffReport: vi.fn(),
  fetchProjectDailyReports: vi.fn(),
  createProjectStaffReport: vi.fn(), deleteProjectStaffReport: vi.fn(), fetchProjectStaffRevisions: vi.fn(),
  fetchWorkRoles: vi.fn(), updateProjectStaffReport: vi.fn(),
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

import HRProjectStaffReports from '../HRProjectStaffReports';

/** Сегодня по местному времени — так считает страница. */
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const PROJECTS = [{ id: 7, name: 'ЖК Нурлы' }, { id: 8, name: 'ЖК Алтын' }];

const BOARD = {
  project_id: 7, project_name: 'ЖК Нурлы', date: '2026-12-01', total_actual: 3,
  total_planned: null, total_daily: 0,
  blocks: [{
    site_id: 1, site_name: 'Объект А', site_block_id: 1, site_block_name: 'Блок 1', report_id: null,
    total_headcount: 0, planned_headcount: null, delta: null, daily_headcount: 0, comment: '', roles: [],
  }],
};

function report(over: Partial<ProjectDailyReportRow> = {}): ProjectDailyReportRow {
  return {
    id: 1, task_id: 11, task_key: 'T-11', task_summary: 'Кладка стен', task_visible: true,
    volume_type_id: 4, volume_type_name: 'Кладка', unit: 'sq_meter', author_id: 5,
    author_name: 'Иван Петров', work_date: localToday(), quantity: 12, headcount: 4,
    comment: 'к1', current_revision: 1, created_at: '2026-12-01T09:00:00Z',
    updated_at: '2026-12-01T09:00:00Z', site_id: 1, site_name: 'Объект А',
    site_block_id: 1, site_block_name: 'Блок 1',
    ...over,
  };
}

function Address() {
  const location = useLocation();
  return <output aria-label="адрес">{location.pathname + location.search}</output>;
}

function renderPage(route = '/tasks/project-daily') {
  return renderWithProviders(<><HRProjectStaffReports /><Address /></>, { route });
}

async function setPeriod(user: ReturnType<typeof userEvent.setup>, from: string, to: string) {
  const fromInput = screen.getByLabelText('Период с');
  const toInput = screen.getByLabelText('Период по');
  await user.clear(fromInput);
  await user.type(fromInput, from);
  await user.clear(toInput);
  await user.type(toInput, to);
}

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue({ atLeast: () => false, can: () => false });
  api.get.mockResolvedValue({ data: {} });
  tasksApi.fetchStaffReportProjects.mockResolvedValue(PROJECTS);
  tasksApi.fetchProjectStaffBoard.mockResolvedValue(BOARD);
  tasksApi.fetchProjectDailyReports.mockResolvedValue([report()]);
  tasksApi.fetchWorkRoles.mockResolvedValue([]);
});

describe('HRProjectStaffReports — «Выработка»', () => {
  it('по умолчанию «Численность», как раньше; ?tab=output — запрос daily-reports с date_from=date_to=дата', async () => {
    const user = userEvent.setup();
    const first = renderPage();
    expect(await screen.findByText('Людей на проекте')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Численность' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(tasksApi.fetchProjectStaffBoard).toHaveBeenCalledWith(7, localToday()));
    expect(tasksApi.fetchProjectDailyReports).not.toHaveBeenCalled();

    // Переключение вкладки пишет ?tab=output в адрес.
    await user.click(screen.getByRole('tab', { name: 'Выработка' }));
    expect(screen.getByLabelText('адрес')).toHaveTextContent('/tasks/project-daily?tab=output');
    await waitFor(() => expect(tasksApi.fetchProjectDailyReports).toHaveBeenCalledWith(7, localToday(), localToday()));
    first.unmount();

    vi.clearAllMocks();
    tasksApi.fetchStaffReportProjects.mockResolvedValue(PROJECTS);
    tasksApi.fetchProjectDailyReports.mockResolvedValue([report()]);
    renderPage('/tasks/project-daily?tab=output');
    expect(await screen.findByRole('tab', { name: 'Выработка' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(tasksApi.fetchProjectDailyReports).toHaveBeenCalledWith(7, localToday(), localToday()));
    expect(await screen.findByText('Кладка стен')).toBeInTheDocument();
  });

  it('группы объект → блок, «Без объекта» последней; ссылка только при task_visible; дата — только у периода больше дня', async () => {
    tasksApi.fetchProjectDailyReports.mockResolvedValue([
      report({ id: 1, task_id: 11, task_key: 'T-11', site_name: 'Объект Б', site_block_name: 'Блок 1' }),
      report({ id: 2, task_id: 12, task_key: 'T-12', task_summary: 'Без места', site_id: null,
        site_name: null, site_block_id: null, site_block_name: null }),
      report({ id: 3, task_id: 13, task_key: 'T-13', task_summary: 'Чужая задача', task_visible: false,
        comment: null, site_name: 'Объект А', site_block_name: 'Блок 2' }),
      report({ id: 4, task_id: 14, task_key: 'T-14', site_name: 'Объект А', site_block_id: null,
        site_block_name: null }),
    ]);
    const user = userEvent.setup();
    renderPage('/tasks/project-daily?tab=output');
    await screen.findByText('Чужая задача');

    const sites = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(sites).toEqual(['Объект А', 'Объект Б', 'Без объекта']);
    const siteA = screen.getByRole('heading', { level: 3, name: 'Объект А' }).closest('section') as HTMLElement;
    expect(within(siteA).getAllByRole('heading', { level: 4 }).map((h) => h.textContent))
      .toEqual(['Блок 2', 'Без блока']);

    expect(screen.getByRole('link', { name: 'T-11' })).toHaveAttribute('href', '/tasks/board?card=11');
    expect(screen.queryByRole('link', { name: 'T-13' })).not.toBeInTheDocument();
    expect(screen.getByText('T-13')).toBeInTheDocument();
    expect(screen.getAllByText('Иван Петров').length).toBe(4);
    expect(screen.getAllByText(/12 м²/).length).toBe(4);

    const day = localToday().split('-').reverse().join('.');
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    const from = [weekAgo.getDate(), weekAgo.getMonth() + 1].map((n) => String(n).padStart(2, '0'))
      .concat(String(weekAgo.getFullYear())).join('.');
    expect(screen.queryByText(day)).not.toBeInTheDocument();
    await setPeriod(user, from, day);
    await waitFor(() => expect(screen.getAllByText(day).length).toBe(4));
  });

  it('2026-09-01…2026-12-03 (94 дня включительно) — запрос не уходит, подсказка; 2026-09-01…2026-12-02 (93) — запрос уходит с этими датами', async () => {
    const user = userEvent.setup();
    renderPage('/tasks/project-daily?tab=output');
    await screen.findByText('Кладка стен');

    await setPeriod(user, '01.09.2026', '03.12.2026');
    expect(await screen.findByText('Период — не больше 93 дней')).toBeInTheDocument();
    expect(tasksApi.fetchProjectDailyReports).not.toHaveBeenCalledWith(7, '2026-09-01', '2026-12-03');

    const toInput = screen.getByLabelText('Период по');
    await user.clear(toInput);
    await user.type(toInput, '02.12.2026');
    await waitFor(() => expect(tasksApi.fetchProjectDailyReports).toHaveBeenCalledWith(7, '2026-09-01', '2026-12-02'));
    expect(screen.queryByText('Период — не больше 93 дней')).not.toBeInTheDocument();
  });

  it('смена проекта или периода — новый запрос; пустой ответ — текст пустоты', async () => {
    const user = userEvent.setup();
    renderPage('/tasks/project-daily?tab=output');
    await screen.findByText('Кладка стен');

    tasksApi.fetchProjectDailyReports.mockResolvedValue([]);
    const project = screen.getAllByRole('combobox').find((el) => el.textContent?.includes('ЖК Нурлы'));
    await user.click(project as HTMLElement);
    await user.click(await screen.findByRole('option', { name: 'ЖК Алтын' }));
    await waitFor(() => expect(tasksApi.fetchProjectDailyReports).toHaveBeenCalledWith(8, localToday(), localToday()));
    expect(await screen.findByText('За этот период отчётов о выработке нет')).toBeInTheDocument();

    await setPeriod(user, '20.11.2026', '30.11.2026');
    await waitFor(() => expect(tasksApi.fetchProjectDailyReports).toHaveBeenCalledWith(8, '2026-11-20', '2026-11-30'));
  });
});
