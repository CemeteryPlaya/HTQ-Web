/**
 * «Открыть на доске» со страницы задачи (этап S6, решение F-02): участнику —
 * личная доска с окном карточки; остальным — доска отдела задачи (основного
 * или отдела-участника), если она доступна, иначе доска проекта, иначе личная.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

const boardsList = vi.hoisted(() => ({ value: { data: undefined, isPending: true } as {
  data: unknown; isPending: boolean;
} }));
vi.mock('../hooks/useBoard', () => ({ useBoardsList: () => boardsList.value }));
vi.mock('@/hooks/useActiveProfile', () => ({ useActiveProfile: () => ({ activeProfile: { id: '77' } }) }));

import { taskBoardUrl } from '../boardRoutes';
import { OpenOnBoardButton } from '../OpenOnBoardButton';
import type { BoardsList } from '../types';

const BOARDS: BoardsList = {
  personal: true,
  departments: [
    { id: 4, name: 'Снабжение', path: '4', depth: 0, source: 'own', is_active: true },
    { id: 9, name: 'Склад', path: '4.9', depth: 1, source: 'own', is_active: true },
  ],
  projects: [{ id: 2, name: 'ЖК Нурлы Жол', color: '#3b82f6', project_ref: null }],
};

const TASK = {
  id: 501, reporter: 1, assignee: 3, supervisor: 5, assignees: [{ user_id: 3 }, { user_id: 6 }],
  department: 4, project: 2,
} as Parameters<typeof taskBoardUrl>[0];

describe('taskBoardUrl', () => {
  it('участнику — личная доска с окном карточки', () => {
    expect(taskBoardUrl(TASK, 6, BOARDS)).toBe('/tasks/board?card=501');
    expect(taskBoardUrl(TASK, 1, BOARDS)).toBe('/tasks/board?card=501');
    expect(taskBoardUrl({ ...TASK, watchers: [{ user_id: 12 }] } as typeof TASK, 12, BOARDS))
      .toBe('/tasks/board?card=501');
  });

  it('неучастнику — доска отдела задачи, если она доступна', () => {
    expect(taskBoardUrl(TASK, 77, BOARDS)).toBe('/tasks/board/department/4?card=501');
  });

  it('основной отдел недоступен — доска отдела-участника', () => {
    expect(taskBoardUrl({ ...TASK, department: 30, department_ids: [30, 9] }, 77, BOARDS))
      .toBe('/tasks/board/department/9?card=501');
  });

  it('доски отдела нет — доска проекта, иначе личная', () => {
    expect(taskBoardUrl({ ...TASK, department: 30 }, 77, BOARDS)).toBe('/tasks/board/project/2?card=501');
    expect(taskBoardUrl({ ...TASK, department: 30, project: 8 }, 77, BOARDS)).toBe('/tasks/board?card=501');
  });

  it('пока список досок не пришёл и человек неизвестен — личная', () => {
    expect(taskBoardUrl(TASK, null, undefined)).toBe('/tasks/board?card=501');
  });
});

describe('OpenOnBoardButton', () => {
  const renderButton = (task: Parameters<typeof taskBoardUrl>[0]) => render(
    <MemoryRouter><OpenOnBoardButton task={task} /></MemoryRouter>,
  );

  it('неучастнику — ждёт список досок, затем ведёт на доску отдела', () => {
    boardsList.value = { data: undefined, isPending: true };
    const { unmount } = renderButton(TASK);
    expect(screen.getByRole('button', { name: 'Открыть на доске' })).toBeDisabled();
    unmount();
    boardsList.value = { data: BOARDS, isPending: false };
    renderButton(TASK);
    expect(screen.getByRole('link', { name: 'Открыть на доске' }))
      .toHaveAttribute('href', '/tasks/board/department/4?card=501');
  });

  it('участнику ссылка не ждёт списка досок', () => {
    boardsList.value = { data: undefined, isPending: true };
    renderButton({ ...TASK, watchers: [{ user_id: 77 }] } as typeof TASK);
    expect(screen.getByRole('link', { name: 'Открыть на доске' })).toHaveAttribute('href', '/tasks/board?card=501');
  });
});
