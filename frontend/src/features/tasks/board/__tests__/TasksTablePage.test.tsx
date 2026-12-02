/**
 * `/tasks/list` (этап S6, решение F-01): реестр — администратору задач;
 * сотруднику — последняя открытая доска с параметрами адреса; пока права
 * грузятся, никуда не уводит.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ admin: false, loading: false }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    isLoading: access.loading,
    atLeast: (module: string, level: string) => module === 'tasks' && level === 'admin' && access.admin,
  }),
}));
vi.mock('@/pages/hr/HRTasks', () => ({ default: () => <p>реестр задач</p> }));
vi.mock('@/components/tasks/TasksLayout', () => {
  const TasksLayoutMock = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="tasks-layout">{children}</div>
  );
  return { default: TasksLayoutMock, TasksLayout: TasksLayoutMock };
});

import { rememberBoard } from '../boardRoutes';
import TasksTablePage from '../TasksTablePage';

function Where() {
  const location = useLocation();
  return <p>{`${location.pathname}${location.search}`}</p>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/tasks/list" element={<TasksTablePage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  Object.assign(access, { admin: false, loading: false });
  localStorage.clear();
});

describe('TasksTablePage', () => {
  it('администратору задач — реестр', () => {
    access.admin = true;
    renderAt('/tasks/list');
    expect(screen.getByText('реестр задач')).toBeInTheDocument();
  });

  it('сотруднику — последняя открытая доска, ?card= переезжает с ней', () => {
    rememberBoard({ kind: 'department', id: 4 });
    renderAt('/tasks/list?card=17');
    expect(screen.getByText('/tasks/board/department/4?card=17')).toBeInTheDocument();
  });

  it('пока права не пришли — не уводит', () => {
    access.loading = true;
    renderAt('/tasks/list');
    expect(screen.queryByText(/\/tasks\/board/)).not.toBeInTheDocument();
    expect(screen.queryByText('реестр задач')).not.toBeInTheDocument();
  });

  it('пока права грузятся — заглушка внутри TasksLayout, переадресации нет', () => {
    access.loading = true;
    renderAt('/tasks/list');
    expect(screen.getByTestId('tasks-layout')).toBeInTheDocument();
    expect(screen.queryByText(/^\//)).not.toBeInTheDocument();
  });
});
