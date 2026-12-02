/**
 * `/tasks/:id` (волна 5, п.1, AC-15): пока профиль грузится, заглушка стоит
 * внутри TasksLayout — меню раздела и «Назад в профиль» видны сразу; выбор
 * страницы задачи не меняется.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  loading: false,
  profile: null as null | { id: number },
  read: false,
  admin: false,
}));

vi.mock('@/components/tasks/TasksLayout', () => {
  const TasksLayoutMock = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="tasks-layout">{children}</div>
  );
  return { default: TasksLayoutMock, TasksLayout: TasksLayoutMock };
});
vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({ activeProfile: state.profile, isLoading: state.loading }),
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    atLeast: (module: string, level: string) => module === 'tasks'
      && ((level === 'read' && (state.read || state.admin)) || (level === 'admin' && state.admin)),
  }),
}));
vi.mock('@/features/tasks/board/hooks/useBoard', () => ({ useMarkSeen: () => undefined }));
vi.mock('@/pages/hr/HRTaskDetail', () => ({ default: () => <p>страница администратора</p> }));
vi.mock('@/pages/hr/EmployeeTaskDetail', () => ({ default: () => <p>страница сотрудника</p> }));

import { TaskDetailRouter } from '../TaskDetailRouter';

function renderAt(url = '/tasks/12') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/tasks/:id" element={<TaskDetailRouter />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  Object.assign(state, { loading: false, profile: null, read: false, admin: false });
});

describe('TaskDetailRouter', () => {
  it('пока профиль грузится — заглушка внутри TasksLayout', () => {
    state.loading = true;
    renderAt();
    expect(screen.getByTestId('tasks-layout')).toBeInTheDocument();
    expect(screen.queryByText(/^страница/)).not.toBeInTheDocument();
  });

  it('сотрудник с tasks:read — EmployeeTaskDetail', () => {
    Object.assign(state, { profile: { id: 3 }, read: true });
    renderAt();
    expect(screen.getByText('страница сотрудника')).toBeInTheDocument();
  });

  it('администратор задач — HRTaskDetail', () => {
    Object.assign(state, { profile: { id: 3 }, admin: true });
    renderAt();
    expect(screen.getByText('страница администратора')).toBeInTheDocument();
  });

  it('без профиля — HRTaskDetail', () => {
    state.read = true;
    renderAt();
    expect(screen.getByText('страница администратора')).toBeInTheDocument();
  });
});
