/**
 * Окно «Создать задачу» с типом «Подбор сотрудника» (рекрутинг, 22.11):
 * вместо отделов, исполнителей и проекта — блок заявки и подсказка сервера,
 * системные типы («Собеседование», «Выход сотрудника») не предлагаются, на
 * сервер уходит блок `extension`, заголовок предлагается сам.
 */
import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateTaskModal } from '@/components/tasks/CreateTaskModal';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const tasksApi = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/tasks')>()),
  createTask: tasksApi.create,
  fetchTaskTypes: vi.fn(async () => [
    { id: 1, slug: 'task', name: 'Задача', color: '#3b82f6', is_system: true, created_at: '', updated_at: '',
      managed: false, creatable: true, hint: null },
    { id: 6, slug: 'recruitment', name: 'Подбор сотрудника', color: '#0ea5e9', is_system: true,
      created_at: '', updated_at: '', managed: true, creatable: true,
      hint: 'Задача уйдёт в отдел «Отдел кадров»' },
    { id: 7, slug: 'interview', name: 'Собеседование', color: '#f59e0b', is_system: true,
      created_at: '', updated_at: '', managed: true, creatable: false, hint: null },
  ]),
  fetchProjects: vi.fn(async () => []),
  fetchSites: vi.fn(async () => []),
  fetchContractors: vi.fn(async () => []),
  fetchContractorWorkers: vi.fn(async () => []),
  fetchRoadmaps: vi.fn(async () => []),
  fetchSiteBlocks: vi.fn(async () => []),
}));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchDepartments: vi.fn(async () => [{ id: 3, name: 'Стройка', is_active: true }]),
  fetchPositions: vi.fn(async () => [
    { id: 9, title: 'Инженер ПТО', department: 3, department_id: 3, department_name: 'Стройка' },
  ]),
  fetchEmployees: vi.fn(async () => []),
}));
vi.mock('@/api/client', () => ({
  default: { get: vi.fn(async () => ({ data: { department_id: 3 } })), post: vi.fn() },
}));

const openSelect = (trigger: HTMLElement) => act(() => {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
});

beforeEach(() => {
  vi.clearAllMocks();
  tasksApi.create.mockResolvedValue({ id: 50 });
});

describe('CreateTaskModal — подбор сотрудника', () => {
  it('блок заявки вместо отделов и исполнителей, подсказка сервера', async () => {
    renderWithProviders(<CreateTaskModal open onOpenChange={vi.fn()} defaultType="recruitment" />);
    expect(await screen.findByText('Задача уйдёт в отдел «Отдел кадров»')).toBeInTheDocument();
    expect(screen.getByLabelText('Сколько человек')).toHaveValue(1);
    expect(screen.queryByText('Отделы')).not.toBeInTheDocument();
    expect(screen.queryByText('Исполнители')).not.toBeInTheDocument();
    expect(screen.queryByText('Принадлежность к проекту')).not.toBeInTheDocument();
  });

  it('системный тип не предлагается', async () => {
    renderWithProviders(<CreateTaskModal open onOpenChange={vi.fn()} />);
    const typeTrigger = (await screen.findAllByRole('combobox'))[0];
    openSelect(typeTrigger);
    expect(await screen.findByRole('option', { name: /Подбор сотрудника/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Собеседование/ })).not.toBeInTheDocument();
  });

  it('уходит блок extension, заголовок предлагается по должности', async () => {
    renderWithProviders(<CreateTaskModal open onOpenChange={vi.fn()} defaultType="recruitment" />);
    // Отдел по умолчанию — свой (employees/me), должность выбирается из его должностей.
    const position = await screen.findByLabelText('Должность');
    await waitFor(() => expect(position).toBeEnabled());
    openSelect(position);
    fireEvent.click(await screen.findByRole('option', { name: 'Инженер ПТО' }));
    fireEvent.change(screen.getByLabelText('Сколько человек'), { target: { value: '2' } });
    await waitFor(() => expect(screen.getByDisplayValue('Подбор: Инженер ПТО — 2 чел.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(1));
    const payload = tasksApi.create.mock.calls[0][0];
    expect(payload).toMatchObject({
      task_type: 'recruitment', summary: 'Подбор: Инженер ПТО — 2 чел.', status: 'todo',
      extension: { department_id: 3, position_id: 9, headcount: 2, desired_start: null },
    });
    expect(payload).not.toHaveProperty('department_ids');
    expect(payload).not.toHaveProperty('assignees');
  });
});
