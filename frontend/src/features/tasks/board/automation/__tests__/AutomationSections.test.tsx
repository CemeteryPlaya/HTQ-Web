/**
 * Разделы автоматизации этапа S5b: команда по сроку собирается в конструкторе,
 * у расписания виден следующий запуск, журнал показывает запуски и фильтр
 * «только проблемы», «Рекомендации» добавляют кнопку и скрываются, шаблон
 * HTQ сначала показывает, что изменится, и только потом применяется.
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
vi.mock('@/api/tasks', () => ({ fetchLabels: vi.fn().mockResolvedValue([]) }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import AutomationPage from '../AutomationPage';
import type { Automation, AutomationCatalog } from '../types';

const BOARD = 'tasks/v1/boards/departments/2';

const CATALOG: AutomationCatalog = {
  triggers: [{ type: 'moved', group: 'move', schema: {} }],
  kinds: { card_button: {}, board_button: {}, due: {}, schedule: {} },
  conditions: [{ type: 'has_due', schema: {} }],
  actions: [
    { type: 'remove_all_labels', group: 'labels', schema: {} },
    { type: 'create_task', group: 'tasks', schema: {} },
  ],
  board_actions: ['create_task', 'notify', 'sort_column'],
  move_triggers: ['moved'],
  transitions: {} as AutomationCatalog['transitions'],
  field_ops: {},
  param_kinds: {},
  variables: ['cardname'],
  limits: {
    conditions: 20, actions: 20, people: 50, automations: 100, chain_depth: 5, chain_actions: 50,
    chain_created: 10, cards_per_run: 200,
  },
};

function automation(over: Partial<Automation>): Automation {
  return {
    id: 5, board_kind: 'department', board_id: 2, kind: 'rule', name: 'Правило', icon: '',
    trigger: { type: 'moved', from_status: null, to_status: null }, conditions: [],
    actions: [{ type: 'remove_all_labels' }], enabled: true, position: 'a', preset_key: null,
    next_run_at: null, broken_reason: null, activated_at: null, created_by: 1, updated_by: 1,
    created_at: '', updated_at: '', ...over,
  };
}

function serve({ admin = true, items = [] as Automation[], runs = null as unknown, suggestions = null as unknown }) {
  api.get.mockImplementation((url: string) => {
    if (url === 'tasks/v1/automation/catalog') return Promise.resolve({ data: CATALOG });
    if (url === `${BOARD}/automation`) return Promise.resolve({ data: items });
    if (url === `${BOARD}/automation/runs`) return Promise.resolve({ data: runs });
    if (url === `${BOARD}/automation/suggestions`) return Promise.resolve({ data: suggestions });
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

function renderAt(section: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/tasks/board/department/:id/automation/:section" element={<AutomationPage />} />
    </Routes>,
    { route: `/tasks/board/department/2/automation/${section}` },
  );
}

async function pick(trigger: HTMLElement, option: RegExp) {
  await userEvent.click(trigger);
  await userEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('меню разделов', () => {
  it('число — только у непустого раздела', async () => {
    serve({ items: [automation({ id: 1 }), automation({ id: 2 })] });
    renderAt('rules');
    const nav = await screen.findByRole('navigation', { name: 'Разделы автоматизации' });
    await waitFor(() => expect(within(nav).getByRole('link', { name: /Правила/ })).toHaveTextContent(/2$/));
    expect(within(nav).getByRole('link', { name: /По сроку/ })).not.toHaveTextContent(/\d/);
  });

  it('сетка разделов не сжимается в прокручиваемой колонке (иначе на телефоне меню сплющено)', async () => {
    serve({});
    renderAt('rules');
    const grid = await screen.findByTestId('automation-sections-grid');
    expect(grid).toHaveClass('shrink-0');
    expect(grid).not.toHaveClass('min-h-0');
    expect(within(grid).getByRole('navigation')).toHaveClass('shrink-0');
  });
});

describe('разделы S5b', () => {
  it('команда по сроку: «за 1 рабочий день до срока» уходит видом due', async () => {
    serve({});
    api.post.mockResolvedValue({ data: automation({ kind: 'due' }) });
    renderAt('due');
    await userEvent.click(await screen.findByRole('button', { name: 'Создать команду по сроку' }));
    await pick(await screen.findByRole('combobox', { name: 'Когда' }), /^до срока$/);
    await pick(screen.getByRole('combobox', { name: 'Дни' }), /^раб\. дн\.$/);
    await userEvent.click(screen.getByRole('button', { name: 'Добавить действие' }));
    await userEvent.type(await screen.findByPlaceholderText('Найти по словам…'), 'снять');
    await userEvent.click(await screen.findByRole('option', { name: 'снять все метки' }));
    expect(screen.getByLabelText('Название')).toHaveValue('За 1 раб. дн. до срока: снять все метки');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BOARD}/automation`, expect.objectContaining({
      kind: 'due', trigger: { type: 'due', offset_days: -1, working: true },
      conditions: [], actions: [{ type: 'remove_all_labels' }],
    })));
  });

  it('у команды по расписанию виден следующий запуск', async () => {
    serve({
      items: [automation({
        id: 7, kind: 'schedule', name: 'Планёрка',
        trigger: { type: 'schedule', freq: 'weekdays', weekdays: [], day_of_month: null, time: '09:00', cards: null },
        actions: [{ type: 'create_task', summary: 'Планёрка', status: 'todo' }],
        next_run_at: '2026-11-03T04:00:00Z',
      })],
    });
    renderAt('schedule');
    expect(await screen.findByText(/По рабочим дням в 09:00 — действия доски/)).toBeInTheDocument();
    expect(screen.getByText(/Следующий запуск:/)).toBeInTheDocument();
  });

  it('журнал: статус и подробности строки, «только проблемы» — в запросе', async () => {
    serve({
      runs: {
        items: [
          { id: 9, rule_id: 5, rule_name: 'Готово — без меток', task: { id: 3, key: 'TASK-3', summary: 'Акт' },
            event: 'moved', status: 'failed', actor_id: 7, details: { error: 'Поля нет' },
            created_at: '2026-11-02T05:00:00Z' },
          { id: 8, rule_id: 5, rule_name: 'Готово — без меток', task: null, event: 'updated',
            status: 'changed', actor_id: 1, details: { before: {}, after: {} },
            created_at: '2026-11-01T05:00:00Z' },
        ],
        next_before: null,
      },
    });
    renderAt('log');
    expect(await screen.findByText('Поля нет')).toBeInTheDocument();
    expect(screen.getByText('Сбой')).toBeInTheDocument();
    expect(screen.getByText('Изменена')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'TASK-3 · Акт' })).toHaveAttribute('href', '/tasks/board/department/2?card=3');
    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`${BOARD}/automation/runs`, { params: { problems: '1' } }));
  });

  it('журнал не запрашивается у того, кто не администратор доски', async () => {
    serve({ admin: false });
    renderAt('log');
    expect(await screen.findByText('Журнал запусков видит администратор доски.')).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalledWith(`${BOARD}/automation/runs`, expect.anything());
  });

  it('рекомендации: «Добавить кнопку» заводит кнопку на карточке, «Скрыть» — скрывает', async () => {
    const actions = [{ type: 'remove_all_labels' }];
    serve({
      suggestions: {
        items: [{ key: 'labels:none', name: 'Снять метки', icon: 'tag', actions, count: 12,
          last_at: '2026-11-01T10:00:00Z' }],
        can_add: true,
      },
    });
    api.post.mockResolvedValue({ data: {} });
    renderAt('suggestions');
    expect(await screen.findByText('Снять метки')).toBeInTheDocument();
    expect(screen.getByText('снять все метки')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Добавить кнопку/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BOARD}/automation`, {
      kind: 'card_button', name: 'Снять метки', icon: 'tag', trigger: { type: 'card_button' },
      conditions: [], actions, enabled: true,
    }));
    await userEvent.click(screen.getByRole('button', { name: /Скрыть/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BOARD}/automation/suggestions/dismiss`,
      { key: 'labels:none' }));
  });

  it('шаблон HTQ: сначала отчёт пробного прогона, потом применение', async () => {
    serve({});
    const report = {
      dry_run: true,
      fields: { created: [], kept: ['Причина ожидания'] }, labels: { created: [], kept: [] },
      templates: { created: [], kept: [] },
      automations: { created: ['Срок завтра — напоминание'], updated: [], unchanged: ['a', 'b'] },
    };
    api.post.mockImplementation((_url: string, body: { dry_run: boolean }) =>
      Promise.resolve({ data: { ...report, dry_run: body.dry_run } }));
    renderAt('rules');
    await userEvent.click(await screen.findByRole('button', { name: /Шаблон процесса HTQ/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Срок завтра — напоминание')).toBeInTheDocument();
    expect(within(dialog).getByText('Автоматизаций шаблона без изменений: 2')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith(`${BOARD}/preset`, { preset: 'htq_process', dry_run: true });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Применить' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BOARD}/preset`,
      { preset: 'htq_process', dry_run: false }));
  });
});
