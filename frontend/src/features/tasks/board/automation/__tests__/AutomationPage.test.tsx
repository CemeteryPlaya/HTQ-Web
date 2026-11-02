/**
 * Страница автоматизации доски (этап S5, решения U-01, U-03): правила фразой,
 * у администратора — переключатель и конструктор, у остальных — только
 * чтение; конструктор собирает «когда → сделать» поиском фраз, читает
 * автоматизацию живой фразой, название берёт из фразы, ошибку сервера
 * показывает у своего шага, недописанную фразу не отправляет.
 */
import { screen, waitFor, within } from '@testing-library/react';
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

const CATALOG: AutomationCatalog = {
  triggers: [
    { type: 'moved', group: 'move', schema: {} },
    { type: 'completed', group: 'move', schema: {} },
    { type: 'label_added', group: 'changes', schema: {} },
  ],
  kinds: { card_button: {}, board_button: {}, due: {}, schedule: {} },
  conditions: [{ type: 'has_label', schema: {} }, { type: 'has_due', schema: {} }],
  actions: [
    { type: 'move', group: 'move', schema: {} },
    { type: 'remove_all_labels', group: 'labels', schema: {} },
    { type: 'add_label', group: 'labels', schema: {} },
    { type: 'create_task', group: 'tasks', schema: {} },
    { type: 'sort_column', group: 'sort', schema: {} },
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

function rule(over: Partial<Automation> = {}): Automation {
  return {
    id: 5, board_kind: 'department', board_id: 2, kind: 'rule', name: 'Готово — без меток', icon: '',
    trigger: { type: 'completed' }, conditions: [], actions: [{ type: 'remove_all_labels' }],
    enabled: true, position: 'a', preset_key: null, next_run_at: null, broken_reason: null,
    activated_at: null, created_by: 1, updated_by: 1, created_at: '', updated_at: '', ...over,
  };
}

function serve({ admin, items }: { admin: boolean; items: Automation[] }) {
  api.get.mockImplementation((url: string) => {
    if (url === 'tasks/v1/automation/catalog') return Promise.resolve({ data: CATALOG });
    if (url === 'tasks/v1/boards/departments/2/automation') return Promise.resolve({ data: items });
    if (url === 'tasks/v1/boards/departments/2/settings') {
      return Promise.resolve({ data: { columns: {}, checklist_templates: [] } });
    }
    if (url === 'tasks/v1/boards/departments/2/fields') return Promise.resolve({ data: [] });
    if (url === 'tasks/v1/people') return Promise.resolve({ data: [] });
    if (url === 'tasks/v1/boards/departments/2') {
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

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/tasks/board/department/:id/automation/:section" element={<AutomationPage />} />
    </Routes>,
    { route: '/tasks/board/department/2/automation/rules' },
  );
}

/** Шаг — поиском в списке фраз (этап S5c): кнопка, слово, вариант. */
async function chooseStep(button: string, search: string, option: string | RegExp) {
  await userEvent.click(await screen.findByRole('button', { name: button }));
  await userEvent.type(await screen.findByPlaceholderText('Найти по словам…'), search);
  await userEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AutomationPage', () => {
  it('администратор видит правило фразой и выключает его', async () => {
    serve({ admin: true, items: [rule()] });
    api.patch.mockResolvedValue({ data: rule({ enabled: false }) });
    renderPage();
    expect(await screen.findByText('Когда карточку отмечают выполненной: снять все метки')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('switch', { name: /Готово — без меток/ }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('tasks/v1/boards/automation/5', { enabled: false }));
  });

  it('сломанное правило объясняет причину; сотрудник видит без правки', async () => {
    serve({ admin: false, items: [rule({ enabled: false, broken_reason: 'удалена метка' })] });
    renderPage();
    expect(await screen.findByText(/Сломана: удалена метка/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать правило' })).not.toBeInTheDocument();
    expect(screen.getByText('Менять автоматизацию может администратор доски.')).toBeInTheDocument();
  });

  it('конструктор: «когда» и «сделать» поиском, живая фраза, название — из фразы', async () => {
    serve({ admin: true, items: [] });
    api.post.mockResolvedValue({ data: rule() });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Создать правило' }));
    const preview = await screen.findByRole('region', { name: 'Как прочитается' });
    expect(preview).toHaveTextContent('Выберите, когда срабатывать, и добавьте действие');

    await chooseStep('Выбрать, когда срабатывать', 'выполненной', 'когда карточку отмечают выполненной');
    expect(preview).toHaveTextContent('Когда карточку отмечают выполненной: добавьте действие');

    await chooseStep('Добавить действие', 'снять', 'снять все метки');
    expect(preview).toHaveTextContent('Когда карточку отмечают выполненной: снять все метки');
    expect(screen.getByLabelText('Название')).toHaveValue('Когда карточку отмечают выполненной: снять все метки');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('tasks/v1/boards/departments/2/automation', {
      kind: 'rule', name: 'Когда карточку отмечают выполненной: снять все метки', icon: '', enabled: true,
      trigger: { type: 'completed' }, conditions: [], actions: [{ type: 'remove_all_labels' }],
    }));
  });

  it('ошибка сервера — у шага, на который она указывает', async () => {
    serve({ admin: true, items: [] });
    api.post.mockRejectedValue({
      response: {
        status: 422,
        data: { detail: 'Действие 1: так нельзя', code: 'automation_invalid', details: { path: 'actions.0' } },
      },
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Создать правило' }));
    await chooseStep('Выбрать, когда срабатывать', 'выполненной', 'когда карточку отмечают выполненной');
    await chooseStep('Добавить действие', 'снять', 'снять все метки');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    const step = (await screen.findByRole('heading', { name: /Сделать/ })).closest('section') as HTMLElement;
    expect(await within(step).findByRole('alert')).toHaveTextContent('Действие 1: так нельзя');
  });

  it('недописанная фраза не уходит на сервер', async () => {
    serve({ admin: true, items: [] });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Создать правило' }));
    await chooseStep('Выбрать, когда срабатывать', 'выполненной', 'когда карточку отмечают выполненной');
    await chooseStep('Добавить действие', 'добавить метку', /^добавить метку/);
    // Пустое место подсвечено сразу — подсказкой, а не ошибкой.
    expect(screen.getByRole('combobox', { name: 'Метка' })).toHaveClass('border-amber-500');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Заполните выделенные поля.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Метка' })).toHaveClass('border-destructive');
    expect(api.post).not.toHaveBeenCalled();
  });
});
