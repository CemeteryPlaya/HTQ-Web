/**
 * Страница общего шаблона `/tasks/automation/shared/:token` (волна 4, п.12;
 * спека §2.6 п.5, п.7, AC-13…AC-17): фраза по снимку имён из ответа
 * (`ref_names`), без запросов к настройкам, полям и автоматизациям какой-либо
 * доски; «Сохранить себе»; один текст на любую нерабочую ссылку; токен не
 * попадает ни в консоль, ни в браузерное хранилище.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/components/tasks/TasksLayout', () => ({
  TasksLayout: ({ title, children }: { title?: string; children: React.ReactNode }) => (
    <div data-testid="tasks-layout" data-title={title}>{children}</div>
  ),
}));
vi.mock('@/api/tasks', () => ({
  fetchLabels: vi.fn().mockResolvedValue([{ id: 4, name: 'Просрочено', color: '#e00' }]),
}));
const boardFields = vi.hoisted(() => ({ useBoardSettings: vi.fn(), useBoardFieldDefs: vi.fn() }));
vi.mock('../../hooks/useBoardFields', () => boardFields);
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import SharedTemplatePage, { refsFromSnapshot } from '../SharedTemplatePage';
import type { AutomationCatalog, RefNames, SharedTemplate } from '../types';

const TOKEN = 'SeCrEt_Token-0123456789abcdefghijklmnopqrstu';

const CATALOG = {
  triggers: [{ type: 'field_changed', schema: {} }], kinds: {}, conditions: [], actions: [],
  board_actions: [], move_triggers: [], transitions: {}, field_ops: { list: { trigger: ['equals'], condition: [], actions: [] } },
  param_kinds: {}, variables: ['cardname'],
  limits: { conditions: 20, actions: 20, people: 50, automations: 100, chain_depth: 5, chain_actions: 50, chain_created: 10, cards_per_run: 200 },
} as unknown as AutomationCatalog;

const REF_NAMES: RefNames = {
  fields: { '21': { name: 'Причина ожидания', type: 'list', options: [{ id: 'o1', name: 'Ждём поставщика' }, { id: 'o2', name: 'Ждём оплату' }] } },
  templates: { t1: 'Приёмка объекта' },
};

function shared(over: Partial<SharedTemplate> = {}): SharedTemplate {
  return {
    name: 'Ждём поставщика — чек-лист', kind: 'rule', icon: '',
    trigger: { type: 'field_changed', field_id: 21, op: 'equals', value: 'o1' },
    conditions: [],
    actions: [
      { type: 'add_checklist', title: 'Приёмка', template_id: 't1' },
      { type: 'add_assignee', user_id: 41 },
    ],
    ref_names: REF_NAMES, owner_name: 'Иван Петров', is_own: false,
    ...over,
  };
}

function serve(result: { data: SharedTemplate } | { status: number }) {
  api.get.mockImplementation((url: string) => {
    if (url === 'tasks/v1/automation/catalog') return Promise.resolve({ data: CATALOG });
    if (url === `tasks/v1/automation-templates/shared/${TOKEN}`) {
      return 'data' in result ? Promise.resolve(result)
        : Promise.reject({ response: { status: result.status, data: { detail: 'Not found' } } });
    }
    if (url === 'tasks/v1/people') return Promise.resolve({ data: [{ id: 41, full_name: 'Ким Анна', email: '' }] });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/tasks/automation/shared/:token" element={<SharedTemplatePage />} />
    </Routes>,
    { route: `/tasks/automation/shared/${TOKEN}` },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SharedTemplatePage', () => {
  it('имя, автор, фраза; поле, вариант, шаблон чек-листа — из ref_names, человек — из people?ids=; запросов к boards/…/settings|fields|automation нет', async () => {
    serve({ data: shared() });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Ждём поставщика — чек-лист' })).toBeInTheDocument();
    expect(screen.getByText(/Иван Петров/)).toBeInTheDocument();
    expect(await screen.findByText(/«Причина ожидания»/)).toBeInTheDocument();
    expect(screen.getByText(/«Ждём поставщика»/)).toBeInTheDocument();
    expect(screen.getByText(/«Приёмка объекта»/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/«Ким Анна»/)).toBeInTheDocument());
    expect(screen.queryByText(/удалено/)).not.toBeInTheDocument();
    expect(screen.queryByText(/#41/)).not.toBeInTheDocument();
    const urls = api.get.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => /boards\/.+\/(settings|fields|automation)/.test(url))).toBe(false);
    expect(api.get).toHaveBeenCalledWith('tasks/v1/people', { params: { ids: '41' } });
    expect(boardFields.useBoardSettings).not.toHaveBeenCalled();
    expect(boardFields.useBoardFieldDefs).not.toHaveBeenCalled();
  });

  it('refsFromSnapshot: options [{id, name, color: null}] в порядке снимка, templates [{id, title, items: []}]', () => {
    const refs = refsFromSnapshot(REF_NAMES, {
      labels: [], people: new Map(), catalog: CATALOG, t: ((key: string, fallback?: string) => fallback ?? key) as never,
    });
    expect(refs.fields).toHaveLength(1);
    expect(refs.fields[0]).toMatchObject({ id: 21, name: 'Причина ожидания', type: 'list' });
    expect(refs.fields[0].options).toEqual([
      { id: 'o1', name: 'Ждём поставщика', color: null },
      { id: 'o2', name: 'Ждём оплату', color: null },
    ]);
    expect(refs.templates).toEqual([{ id: 't1', title: 'Приёмка объекта', items: [] }]);
    expect(refs.columns.map((column) => column.hidden)).not.toContain(true);
    expect(refs.fieldOps).toBe(CATALOG.field_ops);
  });

  it('«Сохранить себе» → copyShared, тост; кнопка недоступна во время запроса', async () => {
    serve({ data: shared() });
    let finish: (value: unknown) => void = () => {};
    api.post.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderPage();
    const button = await screen.findByRole('button', { name: 'Сохранить себе' });
    await userEvent.click(button);
    expect(api.post).toHaveBeenCalledWith(`tasks/v1/automation-templates/shared/${TOKEN}/copy`);
    expect(button).toBeDisabled();
    finish({ data: { id: 99 } });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(
      'Шаблон в «Моих шаблонах» — примените его на странице автоматизации доски',
    ));
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('404 — «Ссылка не работает…», кнопки сохранения нет', async () => {
    serve({ status: 404 });
    renderPage();
    expect(await screen.findByText('Ссылка не работает: её закрыли или выпустили новую')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить себе' })).not.toBeInTheDocument();
  });

  it('имя автора не разрешилось — строки «Автор:» нет', async () => {
    serve({ data: shared({ owner_name: null }) });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Ждём поставщика — чек-лист' })).toBeInTheDocument();
    expect(screen.queryByText(/^Автор:/)).not.toBeInTheDocument();
  });

  it('is_own — «Это ваш шаблон»', async () => {
    serve({ data: shared({ is_own: true }) });
    renderPage();
    expect(await screen.findByText('Это ваш шаблон')).toBeInTheDocument();
  });

  it('страница внутри TasksLayout — и в состоянии 404', async () => {
    serve({ data: shared() });
    const ok = renderPage();
    await screen.findByRole('heading', { name: 'Ждём поставщика — чек-лист' });
    const layout = screen.getByTestId('tasks-layout');
    expect(layout).toHaveAttribute('data-title', 'Задачи');
    expect(within(layout).getByRole('heading', { name: 'Ждём поставщика — чек-лист' })).toBeInTheDocument();
    ok.unmount();

    serve({ status: 404 });
    renderPage();
    const fallback = await screen.findByText('Ссылка не работает: её закрыли или выпустили новую');
    expect(screen.getByTestId('tasks-layout')).toContainElement(fallback);
  });

  it('токена нет ни в console.*, ни в localStorage.setItem', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const)
      .map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    serve({ data: shared() });
    api.post.mockResolvedValue({ data: { id: 99 } });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Сохранить себе' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const printed = [...spies, setItem].flatMap((spy) => spy.mock.calls.flat().map((arg) => String(arg)));
    expect(printed.some((text) => text.includes(TOKEN))).toBe(false);
  });
});
