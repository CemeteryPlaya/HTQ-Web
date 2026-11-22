/**
 * Готовые сценарии (этап S5c, решение U-04): у администратора над пустым
 * списком — карточки сценариев своего вида, при непустом — свёрнутая кнопка;
 * сценарий открывает конструктор заполненным по справочникам доски (метка
 * «Просрочено»), адрес `?recipe=` переживает перезагрузку, сохраняется
 * обычным созданием; сценарий, который на доске уже есть, помечен.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/tasks/TasksLayout', () => ({
  TasksLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/api/tasks', () => ({
  fetchLabels: vi.fn().mockResolvedValue([{ id: 4, name: 'Просрочено', color: '#e00' }]),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import AutomationPage from '../AutomationPage';
import type { Automation, AutomationCatalog } from '../types';

const BOARD = 'tasks/v1/boards/departments/2';

const CATALOG: AutomationCatalog = {
  triggers: [{ type: 'completed', group: 'move', schema: {} }],
  kinds: { card_button: {}, board_button: {}, due: {}, schedule: {} },
  conditions: [],
  actions: [
    { type: 'move', group: 'move', schema: {} },
    { type: 'remove_label', group: 'labels', schema: {} },
  ],
  board_actions: ['create_task', 'notify', 'sort_column'],
  move_triggers: ['moved', 'completed', 'uncompleted', 'cancelled'],
  transitions: {} as AutomationCatalog['transitions'],
  field_ops: {},
  param_kinds: {},
  variables: ['cardname'],
  limits: {
    conditions: 20, actions: 20, people: 50, automations: 100, chain_depth: 5, chain_actions: 50,
    chain_created: 10, cards_per_run: 200,
  },
};

function automation(over: Partial<Automation> = {}): Automation {
  return {
    id: 5, board_kind: 'department', board_id: 2, kind: 'rule', name: 'Готово — без меток', icon: '',
    trigger: { type: 'completed' }, conditions: [], actions: [{ type: 'remove_all_labels' }],
    enabled: true, position: 'a', preset_key: null, next_run_at: null, broken_reason: null,
    activated_at: null, created_by: 1, updated_by: 1, created_at: '', updated_at: '', ...over,
  };
}

function serve({ admin = true, items = [] }: { admin?: boolean; items?: Automation[] }) {
  api.get.mockImplementation((url: string) => {
    if (url === 'tasks/v1/automation/catalog') return Promise.resolve({ data: CATALOG });
    if (url === `${BOARD}/automation`) return Promise.resolve({ data: items });
    if (url === `${BOARD}/settings`) return Promise.resolve({ data: { columns: {}, checklist_templates: [] } });
    if (url === `${BOARD}/fields`) return Promise.resolve({ data: [] });
    if (url === BOARD) {
      return Promise.resolve({
        data: {
          board: { kind: 'department', id: 2, title: 'Главный офис', color: null, settings: { columns: {} } },
          columns: [], can: { admin, reorder: admin, create: true },
        },
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderAt(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/tasks/board/department/:id/automation/:section" element={<AutomationPage />} />
    </Routes>,
    { route: `/tasks/board/department/2/automation/${route}` },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('готовые сценарии', () => {
  it('сценарий правила подставляет метку доски и сохраняется как есть', async () => {
    serve({});
    api.post.mockResolvedValue({ data: automation() });
    renderAt('rules');
    await userEvent.click(await screen.findByRole('button', { name: /Выполнена — снять «Просрочено»/ }));

    expect(await screen.findByRole('region', { name: 'Как прочитается' }))
      .toHaveTextContent('Когда карточку отмечают выполненной: снять метку «Просрочено»');
    expect(screen.getByLabelText('Название')).toHaveValue('Выполнена — снять «Просрочено»');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BOARD}/automation`, {
      kind: 'rule', name: 'Выполнена — снять «Просрочено»', icon: '', enabled: true,
      trigger: { type: 'completed' }, conditions: [], actions: [{ type: 'remove_label', label_id: 4 }],
    }));
  });

  it('кнопка на карточке из адреса `?recipe=` — с названием, значком и шагами', async () => {
    serve({});
    api.post.mockResolvedValue({ data: automation({ kind: 'card_button' }) });
    renderAt('card-buttons?edit=new&recipe=take');

    expect(await screen.findByLabelText('Название кнопки')).toHaveValue('Взять в работу');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BOARD}/automation`, {
      kind: 'card_button', name: 'Взять в работу', icon: 'arrow-right', enabled: true,
      trigger: { type: 'card_button' },
      conditions: [{ type: 'in_column', status: 'todo', negate: false }],
      actions: [{ type: 'move', status: 'in_progress', position: 'top' }, { type: 'join_actor' },
        { type: 'set_start_today' }],
    }));
  });

  it('сценарий, который на доске уже есть, помечен', async () => {
    serve({ items: [automation({ name: 'Своё название', actions: [{ type: 'remove_label', label_id: 4 }] })] });
    renderAt('rules');
    await userEvent.click(await screen.findByRole('button', { name: /Готовые сценарии/ }));
    expect(screen.getByRole('button', { name: /Выполнена — снять «Просрочено».*Уже есть на доске/ }))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Сдана — проверьте/ })).not.toHaveTextContent('Уже есть на доске');
  });

  it('при непустом списке сценарии свёрнуты; сотрудник их не видит', async () => {
    serve({ items: [automation()] });
    const { unmount } = renderAt('rules');
    const toggle = await screen.findByRole('button', { name: /Готовые сценарии/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /Сдана — проверьте/ })).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Сдана — проверьте/ })).toBeInTheDocument();
    unmount();

    serve({ admin: false, items: [automation()] });
    renderAt('rules');
    expect(await screen.findByText('Готово — без меток')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Готовые сценарии/ })).not.toBeInTheDocument();
  });
});
