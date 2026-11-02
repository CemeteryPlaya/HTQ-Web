/**
 * Кнопки автоматизации (этап S5): на карточке — из `home_boards[].buttons`,
 * недоступная неактивна с причиной, отказ сервера показывается его текстом;
 * на доске — включённые кнопки доски в шапке, итог над колонкой — сколько
 * сработало и сколько пропущено.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { Task } from '@/types/tasks';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import { CardButtonsBlock } from '../../card/CardButtonsBlock';
import { BoardButtonsBar } from '../BoardButtonsBar';
import type { Automation } from '../types';

const TASK = {
  id: 5, summary: 'Акт сверки',
  home_boards: [{
    kind: 'department', id: 2, title: 'Главный офис', fields: [], checklist_templates: [],
    buttons: [
      { id: 9, name: 'Взять в работу', icon: 'arrow-right', available: true, reason: null },
      { id: 10, name: 'Сдать', icon: 'circle-check', available: false, reason: 'Карточка не в «Исполнении»' },
    ],
  }],
} as unknown as Task;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CardButtonsBlock', () => {
  it('недоступная кнопка неактивна и называет причину', () => {
    renderWithProviders(<CardButtonsBlock task={TASK} />);
    const submit = screen.getByRole('button', { name: /Сдать/ });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('title', 'Карточка не в «Исполнении»');
  });

  it('нажатие запускает кнопку; отказ — текстом сервера', async () => {
    api.post.mockResolvedValueOnce({ data: { status: 'ok' } });
    renderWithProviders(<CardButtonsBlock task={TASK} />);
    await userEvent.click(screen.getByRole('button', { name: /Взять в работу/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('tasks/v1/tasks/5/buttons/9'));
    expect(toast.success).toHaveBeenCalledWith('«Взять в работу» — готово');

    api.post.mockRejectedValueOnce({
      response: { status: 409, data: { detail: 'Условия кнопки не сошлись', code: 'automation_not_applicable' } },
    });
    await userEvent.click(screen.getByRole('button', { name: /Взять в работу/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Условия кнопки не сошлись', undefined));
  });

  it('без кнопок блока нет', () => {
    const { container } = renderWithProviders(<CardButtonsBlock task={{ ...TASK, home_boards: [] } as Task} />);
    expect(container).toBeEmptyDOMElement();
  });
});

function boardButton(over: Partial<Automation>): Automation {
  return {
    id: 21, board_kind: 'department', board_id: 2, kind: 'board_button', name: 'Разобрать входящие',
    icon: 'inbox', trigger: { type: 'board_button', cards: { status: 'todo' } }, conditions: [],
    actions: [{ type: 'add_label', label_id: 4 }], enabled: true, position: 'a', preset_key: null,
    next_run_at: null, broken_reason: null, activated_at: null, created_by: 1, updated_by: 1,
    created_at: '', updated_at: '', ...over,
  };
}

describe('BoardButtonsBar', () => {
  it('показывает включённые кнопки доски; итог — сработало и пропущено', async () => {
    api.get.mockResolvedValue({
      data: [boardButton({}), boardButton({ id: 22, name: 'Выключенная', enabled: false }),
        boardButton({ id: 23, kind: 'rule', name: 'Правило' })],
    });
    api.post.mockResolvedValue({ data: { status: 'ok', cards: 3, done: 3, skipped: 2 } });
    renderWithProviders(<BoardButtonsBar boardKey={{ kind: 'department', id: 2 }} />);

    await userEvent.click(await screen.findByRole('button', { name: /Разобрать входящие/ }));
    expect(screen.queryByRole('button', { name: /Выключенная/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Правило/ })).not.toBeInTheDocument();
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('tasks/v1/boards/departments/2/buttons/21'));
    expect(toast.success).toHaveBeenCalledWith('«Разобрать входящие»: сработало на 3 из 3 карточек');
    expect(toast.info).toHaveBeenCalledWith('Пропущено карточек, которые вы не ведёте: 2');
  });
});
