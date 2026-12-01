/**
 * Шаблоны автоматизации в интерфейсе (волна 4, п.12; спека §2.6 п.1–4,
 * AC-1…AC-12, AC-19…AC-23): «Сохранить как шаблон» у каждого смотрящего,
 * раздел «Мои шаблоны», конструктор с `?template=` (черновик для доски после
 * `refs.ready`, плашка «Убрано…», пометки обязательных мест на самом шаге —
 * `__required`, явное «Оставить: <пусто>»), «Поделиться» и «Удалить».
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/components/tasks/TasksLayout', () => ({
  TasksLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/api/tasks', () => ({
  fetchLabels: vi.fn().mockResolvedValue([{ id: 4, name: 'Просрочено', color: '#e00' }]),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import AutomationPage from '../AutomationPage';
import { Phrase } from '../Phrase';
import { missingSlots, PHRASES, phraseSpec, REQUIRED_MARK, type PhraseSpec } from '../phrases';
import { PEOPLE_PARAMS, PERSON_PARAMS } from '../refs';
import { incomplete } from '../render';
import type {
  Automation, AutomationCatalog, AutomationKind, AutomationTemplate, RemovedRef, Step, TemplateDraft,
} from '../types';

const CATALOG: AutomationCatalog = {
  triggers: [
    { type: 'completed', group: 'move', schema: {} },
    { type: 'label_added', group: 'changes', schema: {} },
  ],
  kinds: { card_button: {}, board_button: {}, due: {}, schedule: {} },
  conditions: [{ type: 'has_label', schema: {} }],
  actions: [
    { type: 'remove_all_labels', group: 'labels', schema: {} },
    { type: 'add_label', group: 'labels', schema: {} },
    { type: 'add_assignee', group: 'people', schema: {} },
    { type: 'notify', group: 'people', schema: {} },
    { type: 'add_checklist', group: 'checklists', schema: {} },
    { type: 'create_task', group: 'tasks', schema: {} },
  ],
  board_actions: ['create_task', 'notify', 'sort_column'],
  move_triggers: ['completed'],
  transitions: {} as AutomationCatalog['transitions'],
  field_ops: {},
  param_kinds: {},
  variables: ['cardname'],
  limits: {
    conditions: 20, actions: 20, people: 50, automations: 100, chain_depth: 5, chain_actions: 50,
    chain_created: 10, cards_per_run: 200,
  },
};

const PEOPLE: Record<number, string> = { 12: 'Сапаров Ерлан', 41: 'Ким Анна', 42: 'Петров Олег' };
const CL_TEMPLATES = [{ id: 't1', title: 'Приёмка', items: ['Акт'] }];

function rule(over: Partial<Automation> = {}): Automation {
  return {
    id: 5, board_kind: 'department', board_id: 2, kind: 'rule', name: 'Готово — без меток', icon: '',
    trigger: { type: 'completed' }, conditions: [], actions: [{ type: 'remove_all_labels' }],
    enabled: true, position: 'a', preset_key: null, next_run_at: null, broken_reason: null,
    activated_at: null, created_by: 1, updated_by: 1, created_at: '', updated_at: '', ...over,
  };
}

function template(over: Partial<AutomationTemplate> = {}): AutomationTemplate {
  return {
    id: 7, name: 'Шаблон', kind: 'rule', icon: '', trigger: { type: 'completed' }, conditions: [],
    actions: [{ type: 'remove_all_labels' }], ref_names: { fields: {}, templates: {} },
    source_rule_id: 5, shared: false, shared_at: null, created_at: '2026-12-01T09:00:00Z',
    updated_at: '2026-12-01T09:00:00Z', ...over,
  };
}

function draftOf(over: Partial<TemplateDraft> = {}): TemplateDraft {
  return {
    kind: 'rule', name: 'Из шаблона', icon: '', trigger: { type: 'completed' }, conditions: [],
    actions: [{ type: 'remove_all_labels' }], enabled: true, removed: [], ...over,
  };
}

interface Serve {
  admin?: boolean;
  items?: Automation[];
  templates?: AutomationTemplate[];
  draft?: TemplateDraft | (() => Promise<unknown>);
  board?: string;
  checklistTemplates?: typeof CL_TEMPLATES;
}

function serve({
  admin = true, items = [], templates = [], draft = draftOf(), board = 'boards/departments/2',
  checklistTemplates = CL_TEMPLATES,
}: Serve = {}) {
  const base = `tasks/v1/${board}`;
  api.get.mockImplementation((url: string, config?: { params?: Record<string, string> }) => {
    if (url === 'tasks/v1/automation/catalog') return Promise.resolve({ data: CATALOG });
    if (url === `${base}/automation`) return Promise.resolve({ data: items });
    if (url === `${base}/settings`) {
      return Promise.resolve({ data: { columns: {}, checklist_templates: checklistTemplates } });
    }
    if (url === `${base}/fields`) return Promise.resolve({ data: [] });
    if (url === 'tasks/v1/people') {
      const ids = String(config?.params?.ids ?? '').split(',').map(Number).filter(Boolean);
      return Promise.resolve({ data: ids.filter((id) => PEOPLE[id]).map((id) => ({ id, full_name: PEOPLE[id], email: '' })) });
    }
    if (url === base) {
      return Promise.resolve({
        data: {
          board: { kind: 'department', id: 2, title: 'Главный офис', color: null, settings: { columns: {} } },
          columns: [], can: { admin, reorder: admin, create: true },
        },
      });
    }
    if (url === 'tasks/v1/automation-templates') return Promise.resolve({ data: templates });
    if (/^tasks\/v1\/automation-templates\/\d+\/draft$/.test(url)) {
      return typeof draft === 'function' ? draft() : Promise.resolve({ data: draft });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  api.post.mockResolvedValue({ data: rule() });
  api.delete.mockResolvedValue({ data: '' });
}

const getCalls = (pattern: RegExp) => api.get.mock.calls.filter(([url]) => pattern.test(String(url)));
const LIST = /^tasks\/v1\/automation-templates$/;
const DRAFT = /^tasks\/v1\/automation-templates\/\d+\/draft$/;

function Address() {
  const location = useLocation();
  return <output aria-label="адрес">{location.pathname + location.search}</output>;
}

function renderPage(route: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/tasks/board/department/:id/automation/:section" element={<AutomationPage />} />
        <Route path="/tasks/board/project/:id/automation/:section" element={<AutomationPage />} />
      </Routes>
      <Address />
    </>,
    { route },
  );
}

const address = () => screen.getByLabelText('адрес').textContent ?? '';

/** Тело последнего создания автоматизации. */
const createdBody = () => api.post.mock.calls.filter(([url]) => /\/automation$/.test(String(url))).at(-1)?.[1] as
  Record<string, unknown> | undefined;

/** Есть ли где-нибудь в значении ключ `__required`. */
function hasMark(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasMark);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, item]) => key === REQUIRED_MARK || hasMark(item));
  }
  return false;
}

async function openDraft(draft: TemplateDraft, extra: Serve = {}) {
  serve({ draft, ...extra });
  renderPage(`/tasks/board/department/2/automation/${sectionOf(draft.kind)}?edit=new&template=5`);
  await waitFor(() => expect(getCalls(DRAFT)).toHaveLength(1));
  await screen.findByRole('button', { name: 'Сохранить' });
}

function sectionOf(kind: AutomationKind) {
  return ({ rule: 'rules', card_button: 'card-buttons', board_button: 'board-buttons', due: 'due', schedule: 'schedule' })[kind];
}

const save = () => userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
const created = () => api.post.mock.calls.filter(([url]) => /\/automation$/.test(String(url)));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('«Сохранить как шаблон» и «Мои шаблоны»', () => {
  it('«Сохранить как шаблон» у смотрящего без права правки, прочие действия скрыты', async () => {
    serve({ admin: false, items: [rule()] });
    renderPage('/tasks/board/department/2/automation/rules');
    expect(await screen.findByRole('button', { name: 'Сохранить как шаблон: Готово — без меток' })).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Изменить/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Удалить/ })).not.toBeInTheDocument();
  });

  it('окно с именем автоматизации → fromRule(id, name), тост; пустое имя — кнопка недоступна', async () => {
    serve({ admin: false, items: [rule()] });
    api.post.mockResolvedValue({ data: template() });
    renderPage('/tasks/board/department/2/automation/rules');
    await userEvent.click(await screen.findByRole('button', { name: 'Сохранить как шаблон: Готово — без меток' }));
    const dialog = await screen.findByRole('dialog', { name: 'Сохранить как шаблон' });
    const input = within(dialog).getByLabelText('Название шаблона');
    expect(input).toHaveValue('Готово — без меток');
    await userEvent.clear(input);
    expect(within(dialog).getByRole('button', { name: 'Сохранить шаблон' })).toBeDisabled();
    await userEvent.type(input, 'Мой шаблон');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить шаблон' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      'tasks/v1/boards/automation/5/to-template', { name: 'Мой шаблон' },
    ));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Шаблон сохранён', expect.anything()));
  });

  it('раздел «Мои шаблоны» в меню, адрес …/automation/templates', async () => {
    serve({ items: [rule()] });
    renderPage('/tasks/board/department/2/automation/rules');
    const nav = await screen.findByRole('navigation', { name: 'Разделы автоматизации' });
    expect(within(nav).getByRole('link', { name: /Мои шаблоны/ }))
      .toHaveAttribute('href', '/tasks/board/department/2/automation/templates');
  });

  it('фразы шаблонов, «Уже есть на доске» по фразе и виду; люди только из шаблона — один запрос people с их ids, имя вместо #41', async () => {
    serve({
      items: [
        rule({ actions: [{ type: 'add_assignee', user_id: 12 }] }),
        // Правило без триггера читается так же, как кнопка «Снять все метки», — но вид другой.
        rule({ id: 6, name: 'Без триггера', trigger: { type: '' } }),
      ],
      templates: [
        template({ id: 7, name: 'Как на доске', actions: [{ type: 'add_assignee', user_id: 12 }] }),
        template({ id: 8, name: 'Кнопка', kind: 'card_button', trigger: { type: 'card_button' } }),
        template({ id: 9, name: 'Уведомить Ким', actions: [{ type: 'notify', user_ids: [41], text: 'Срочно' }] }),
      ],
    });
    renderPage('/tasks/board/department/2/automation/templates');
    const same = (await screen.findByText('Как на доске')).closest('li') as HTMLElement;
    expect(within(same).getByText('Уже есть на доске')).toBeInTheDocument();
    const button = screen.getByText('Кнопка').closest('li') as HTMLElement;
    expect(within(button).getByText('Снять все метки')).toBeInTheDocument();
    expect(within(button).queryByText('Уже есть на доске')).not.toBeInTheDocument();
    const notify = screen.getByText('Уведомить Ким').closest('li') as HTMLElement;
    await waitFor(() => expect(within(notify).getByText(/«Ким Анна»/)).toBeInTheDocument());
    expect(within(notify).queryByText(/#41/)).not.toBeInTheDocument();
    const withKim = getCalls(/^tasks\/v1\/people$/).filter(([, config]) => String(config?.params?.ids).split(',').includes('41'));
    expect(withKim).toHaveLength(1);
    expect(String(withKim[0][1].params.ids).split(',')).toEqual(expect.arrayContaining(['12', '41']));
  });

  it('шаблон с чужой доски: поле и вариант — по снимку ref_names, а не «удалено (#…)» и сырой id', async () => {
    serve({
      templates: [template({
        id: 11, name: 'Чужое поле',
        actions: [{ type: 'set_field', field_id: 99, mode: 'value', value: 'ab12cd34', days: 0, working: false }],
        ref_names: {
          fields: { 99: { name: 'Причина ожидания', type: 'list', options: [{ id: 'ab12cd34', name: 'Ждём поставщика' }] } },
          templates: {},
        },
      })],
    });
    renderPage('/tasks/board/department/2/automation/templates');
    const row = (await screen.findByText('Чужое поле')).closest('li') as HTMLElement;
    await waitFor(() => expect(within(row).getByText(/«Причина ожидания»/)).toBeInTheDocument());
    expect(within(row).getByText(/«Ждём поставщика»/)).toBeInTheDocument();
    expect(within(row).queryByText(/удалено/)).not.toBeInTheDocument();
    expect(within(row).queryByText(/ab12cd34/)).not.toBeInTheDocument();
  });

  it('переход «Мои шаблоны» → «Правила»: людей шаблонов из кэша в запросе people больше нет', async () => {
    serve({
      items: [rule({ actions: [{ type: 'add_assignee', user_id: 12 }] })],
      templates: [template({ id: 9, name: 'Уведомить Ким', actions: [{ type: 'notify', user_ids: [41], text: 'Срочно' }] })],
    });
    renderPage('/tasks/board/department/2/automation/templates');
    const notify = (await screen.findByText('Уведомить Ким')).closest('li') as HTMLElement;
    await waitFor(() => expect(within(notify).getByText(/«Ким Анна»/)).toBeInTheDocument());
    const nav = screen.getByRole('navigation', { name: 'Разделы автоматизации' });
    const before = getCalls(/^tasks\/v1\/people$/).length;
    await userEvent.click(within(nav).getByRole('link', { name: /^Правила/ }));
    await screen.findByText('Готово — без меток');
    await waitFor(() => expect(getCalls(/^tasks\/v1\/people$/).length).toBeGreaterThan(before));
    const last = getCalls(/^tasks\/v1\/people$/).at(-1)!;
    expect(String(last[1].params.ids).split(',')).toEqual(['12']);
  });

  it('assignee_ids create_task — в ids запроса people и имя во фразе; на разделе «Правила» без extraSteps — то же', async () => {
    const createTask: Step = {
      type: 'create_task', summary: 'Проверить', status: 'todo', assignee_ids: [42], due_in_days: null,
      due_working: false, label_ids: [], priority: null, template_id: null, description: '', unique: false,
    };
    serve({ templates: [template({ name: 'Поставить задачу', actions: [createTask] })] });
    const first = renderPage('/tasks/board/department/2/automation/templates');
    const row = (await screen.findByText('Поставить задачу')).closest('li') as HTMLElement;
    await waitFor(() => expect(within(row).getByText(/«Петров Олег»/)).toBeInTheDocument());
    expect(getCalls(/^tasks\/v1\/people$/).some(([, config]) => String(config?.params?.ids).split(',').includes('42'))).toBe(true);
    first.unmount();

    vi.clearAllMocks();
    serve({ items: [rule({ name: 'Правило с задачей', actions: [createTask] })] });
    renderPage('/tasks/board/department/2/automation/rules');
    await screen.findByText('Правило с задачей');
    await waitFor(() => expect(screen.getByText(/«Петров Олег»/)).toBeInTheDocument());
    expect(getCalls(LIST)).toHaveLength(0);
  });

  it('сторож PERSON_PARAMS/PEOPLE_PARAMS по PHRASES; подменный слот people с новым именем валит проверку', () => {
    const uncovered = (specs: readonly PhraseSpec[]) => specs.flatMap((spec) => spec.slots
      .filter((slot) => (slot.kind === 'person' && !(PERSON_PARAMS as readonly string[]).includes(slot.name))
        || (slot.kind === 'people' && !(PEOPLE_PARAMS as readonly string[]).includes(slot.name)))
      .map((slot) => `${spec.role}.${spec.type}.${slot.name}`));
    expect(uncovered(PHRASES)).toEqual([]);
    const fake: PhraseSpec = { role: 'action', type: 'fake', slots: [{ name: 'watcher_ids', kind: 'people' }], defaults: {} };
    expect(uncovered([...PHRASES, fake])).toEqual(['action.fake.watcher_ids']);
  });

  it('на разделе «Правила» и в конструкторе ?edit=new без template запроса automation-templates нет', async () => {
    serve({ items: [rule()] });
    const rules = renderPage('/tasks/board/department/2/automation/rules');
    await screen.findByText('Готово — без меток');
    rules.unmount();
    serve({ items: [rule()] });
    const builder = renderPage('/tasks/board/department/2/automation/rules?edit=new');
    await screen.findByRole('button', { name: 'Сохранить' });
    builder.unmount();
    expect(getCalls(LIST)).toHaveLength(0);

    serve({ items: [rule()] });
    const section = renderPage('/tasks/board/department/2/automation/templates');
    await screen.findByText(/Сохраните автоматизацию как шаблон/);
    expect(getCalls(LIST)).toHaveLength(1);
    section.unmount();

    vi.clearAllMocks();
    await openDraft(draftOf());
    expect(getCalls(LIST)).toHaveLength(1);
  });

  it('«Применить» только при canEdit → …/automation/<раздел вида>?edit=new&template=<id>', async () => {
    serve({ admin: false, templates: [template({ id: 11, kind: 'card_button', trigger: { type: 'card_button' } })] });
    const viewer = renderPage('/tasks/board/department/2/automation/templates?x=1');
    await screen.findByText('Шаблон');
    expect(screen.queryByRole('button', { name: /Применить/ })).not.toBeInTheDocument();
    viewer.unmount();

    serve({ templates: [template({ id: 11, kind: 'card_button', trigger: { type: 'card_button' } })] });
    renderPage('/tasks/board/department/2/automation/templates?x=1');
    await userEvent.click(await screen.findByRole('button', { name: 'Применить: Шаблон' }));
    expect(address()).toBe('/tasks/board/department/2/automation/card-buttons?edit=new&template=11');
  });

  it('«Поделиться» — origin + path в буфер, предупреждение у уже общего; «Закрыть ссылку» → unshare', async () => {
    const user = userEvent.setup();
    serve({ templates: [template({ id: 7, name: 'Общий', shared: true, shared_at: '2026-12-01T10:00:00Z' })] });
    api.post.mockResolvedValue({ data: { path: '/tasks/automation/shared/NEWTOKEN' } });
    renderPage('/tasks/board/department/2/automation/templates');
    await user.click(await screen.findByRole('button', { name: 'Поделиться: Общий' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('tasks/v1/automation-templates/7/share'));
    await waitFor(async () => expect(await navigator.clipboard.readText())
      .toBe(`${window.location.origin}/tasks/automation/shared/NEWTOKEN`));
    expect(toast.success).toHaveBeenCalledWith('Ссылка скопирована — прежняя ссылка больше не работает');

    await user.click(screen.getByRole('button', { name: 'Закрыть ссылку: Общий' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('tasks/v1/automation-templates/7/share'));
  });

  it('«Удалить» с подтверждением → remove и перечитывание', async () => {
    serve({ templates: [template({ id: 7, name: 'Лишний' })] });
    renderPage('/tasks/board/department/2/automation/templates');
    await userEvent.click(await screen.findByRole('button', { name: 'Удалить шаблон: Лишний' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(api.delete).not.toHaveBeenCalled();
    const before = getCalls(LIST).length;
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('tasks/v1/automation-templates/7'));
    await waitFor(() => expect(getCalls(LIST).length).toBeGreaterThan(before));
  });
});

describe('конструктор с ?template=', () => {
  it('draft после refs.ready с params {board: "department:7"} и {board: "project:3"}; шаги, имя, иконка из ответа', async () => {
    const draft = draftOf({
      kind: 'card_button', name: 'Взять в работу', icon: 'flag', trigger: { type: 'card_button' },
      actions: [{ type: 'add_label', label_id: null }],
    });
    serve({ draft, board: 'boards/departments/7' });
    const dept = renderPage('/tasks/board/department/7/automation/card-buttons?edit=new&template=5');
    await waitFor(() => expect(getCalls(DRAFT)).toHaveLength(1));
    const calls = api.get.mock.calls.map(([url]) => String(url));
    const draftAt = calls.findIndex((url) => DRAFT.test(url));
    for (const ready of ['tasks/v1/automation/catalog', 'tasks/v1/boards/departments/7/settings', 'tasks/v1/boards/departments/7/fields']) {
      expect(calls.indexOf(ready)).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(ready)).toBeLessThan(draftAt);
    }
    expect(getCalls(DRAFT)[0]).toEqual(['tasks/v1/automation-templates/5/draft', { params: { board: 'department:7' } }]);
    expect(await screen.findByLabelText('Название кнопки')).toHaveValue('Взять в работу');
    expect(screen.getByRole('combobox', { name: 'Метка' })).toHaveClass('border-amber-500');
    dept.unmount();

    vi.clearAllMocks();
    serve({ draft, board: 'boards/projects/3' });
    renderPage('/tasks/board/project/3/automation/card-buttons?edit=new&template=5');
    await waitFor(() => expect(getCalls(DRAFT)).toHaveLength(1));
    expect(getCalls(DRAFT)[0][1]).toEqual({ params: { board: 'project:3' } });
  });

  it('плашка «Убрано…»: 2 человека, 1 поле, 1 вариант; пустой removed — без плашки', async () => {
    const removed: RemovedRef[] = [
      { path: 'actions.0.user_ids', ref: 'user', id: 9, required: false },
      { path: 'actions.0.user_ids', ref: 'user', id: 10, required: false },
      { path: 'trigger.field_id', ref: 'field', id: 3, required: true },
      { path: 'actions.1.value', ref: 'option', id: 'o2', required: true },
    ];
    await openDraft(draftOf({ removed }));
    const banner = await screen.findByRole('status', { name: 'Убрано' });
    expect(banner).toHaveTextContent('Убрано то, чего нет на этой доске: 2 человека, 1 поле, 1 вариант');
    vi.clearAllMocks();
  });

  it('пустой removed — без плашки', async () => {
    await openDraft(draftOf({ removed: [] }));
    expect(screen.queryByRole('status', { name: 'Убрано' })).not.toBeInTheDocument();
  });

  it('required: true держит место (label_added), без строки removed — сохраняется сразу, required: false — не держит', async () => {
    const labelRule = { trigger: { type: 'label_added', label_id: null }, actions: [{ type: 'remove_all_labels' }] };
    const first = await openDraftAndReturn(draftOf({
      ...labelRule, removed: [{ path: 'trigger.label_id', ref: 'label', id: 9, required: true }],
    }));
    await save();
    expect(created()).toHaveLength(0);
    await userEvent.click(screen.getByRole('combobox', { name: 'Метка' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Просрочено' }));
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    expect(createdBody()?.trigger).toEqual({ type: 'label_added', label_id: 4 });
    first.unmount();

    vi.clearAllMocks();
    const second = await openDraftAndReturn(draftOf({ ...labelRule, removed: [] }));
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    second.unmount();

    vi.clearAllMocks();
    await openDraft(draftOf({
      actions: [{ type: 'notify', user_ids: [12], text: 'Готово' }],
      removed: [{ path: 'actions.0.user_ids', ref: 'user', id: 9, required: false }],
    }));
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
  });

  it.each([
    ['(а) add_checklist без шаблонов на доске', draftOf({
      actions: [{ type: 'add_checklist', title: 'Приёмка', template_id: null }],
      removed: [{ path: 'actions.0.template_id', ref: 'template', id: 't9', required: true }],
    }), 'Оставить: пустым', (body: Record<string, unknown>) => {
      expect((body.actions as Step[])[0]).toEqual({ type: 'add_checklist', title: 'Приёмка', template_id: null });
    }],
    ['(б) create_task — шаг цел', draftOf({
      actions: [{
        type: 'create_task', summary: 'Акт', status: 'todo', assignee_ids: [], due_in_days: 3,
        due_working: true, label_ids: [], priority: 'high', template_id: null, description: 'Подписать', unique: true,
      }],
      removed: [{ path: 'actions.0.template_id', ref: 'template', id: 't9', required: true }],
    }), 'Оставить: без чек-листа', (body: Record<string, unknown>) => {
      expect((body.actions as Step[])[0]).toMatchObject({
        type: 'create_task', summary: 'Акт', description: 'Подписать', due_in_days: 3, priority: 'high',
        unique: true, template_id: null,
      });
    }],
    ['(в) label_added', draftOf({
      trigger: { type: 'label_added', label_id: null },
      removed: [{ path: 'trigger.label_id', ref: 'label', id: 9, required: true }],
    }), 'Оставить: любую метку', (body: Record<string, unknown>) => {
      expect(body.trigger).toEqual({ type: 'label_added', label_id: null });
    }],
    ['(г) create_task.label_ids', draftOf({
      actions: [{
        type: 'create_task', summary: 'Акт', status: 'todo', assignee_ids: [], due_in_days: null,
        due_working: false, label_ids: [], priority: null, template_id: null, description: '', unique: false,
      }],
      removed: [{ path: 'actions.0.label_ids', ref: 'label', id: 9, required: true }],
    }), 'Оставить: без меток', (body: Record<string, unknown>) => {
      expect((body.actions as Step[])[0].label_ids).toEqual([]);
    }],
    ['(г) create_task.assignee_ids', draftOf({
      actions: [{
        type: 'create_task', summary: 'Акт', status: 'todo', assignee_ids: [], due_in_days: null,
        due_working: false, label_ids: [], priority: null, template_id: null, description: '', unique: false,
      }],
      removed: [{ path: 'actions.0.assignee_ids', ref: 'user', id: 9, required: true }],
    }), 'Оставить: без исполнителей', (body: Record<string, unknown>) => {
      expect((body.actions as Step[])[0].assignee_ids).toEqual([]);
    }],
  ])('«Оставить: …» %s', async (_name, draft, button, check) => {
    await openDraft(draft, { checklistTemplates: [] });
    await save();
    expect(created()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: button }));
    expect(screen.queryByRole('button', { name: button })).not.toBeInTheDocument();
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    const body = createdBody() as Record<string, unknown>;
    expect(hasMark(body)).toBe(false);
    check(body);
  });

  it('«Оставить: …» (д): нет у непомеченного optional-места и у помеченного места без optional', async () => {
    serve({ items: [] });
    const recipe = renderPage('/tasks/board/department/2/automation/rules?edit=new&recipe=new_task_checklist');
    await screen.findByRole('button', { name: 'Сохранить' });
    expect(screen.queryByRole('button', { name: /^Оставить:/ })).not.toBeInTheDocument();
    recipe.unmount();

    vi.clearAllMocks();
    await openDraft(draftOf({
      actions: [{ type: 'add_assignee', user_id: null }],
      removed: [{ path: 'actions.0.user_id', ref: 'user', id: 9, required: true }],
    }));
    expect(screen.queryByRole('button', { name: /^Оставить:/ })).not.toBeInTheDocument();
    await save();
    expect(created()).toHaveLength(0);
  });

  it('«Оставить: …» (е): заполненное помеченное место — кнопка видна, нажатие возвращает null и снимает пометку', async () => {
    await openDraft(draftOf({
      trigger: { type: 'label_added', label_id: null },
      removed: [{ path: 'trigger.label_id', ref: 'label', id: 9, required: true }],
    }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Метка' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Просрочено' }));
    await userEvent.click(screen.getByRole('button', { name: 'Оставить: любую метку' }));
    expect(screen.queryByRole('button', { name: 'Оставить: любую метку' })).not.toBeInTheDocument();
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    expect(createdBody()?.trigger).toEqual({ type: 'label_added', label_id: null });
  });

  it('вид шаблона не совпал с разделом — пустой черновик; 422 outdated — тост с текстом сервера и пустой черновик', async () => {
    const mismatch = await openDraftAndReturn(draftOf({ kind: 'card_button', trigger: { type: 'card_button' }, name: 'Чужой вид' }), 'rules');
    expect(screen.getByRole('button', { name: 'Выбрать, когда срабатывать' })).toBeInTheDocument();
    expect(screen.getByLabelText('Название')).not.toHaveValue('Чужой вид');
    mismatch.unmount();

    vi.clearAllMocks();
    const detail = 'Шаблон сохранён в прежнем виде автоматизаций — сохраните его заново с доски';
    serve({
      draft: () => Promise.reject({ response: { status: 422, data: { detail, code: 'automation_template_outdated' } } }),
    });
    renderPage('/tasks/board/department/2/automation/rules?edit=new&template=5');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(detail, undefined));
    expect(await screen.findByRole('button', { name: 'Выбрать, когда срабатывать' })).toBeInTheDocument();
  });

  it('edit=new&recipe=x&template=5 — берётся шаблон', async () => {
    serve({ draft: draftOf({ name: 'Из шаблона' }) });
    renderPage('/tasks/board/department/2/automation/rules?edit=new&recipe=done_unmark_overdue&template=5');
    expect(await screen.findByLabelText('Название')).toHaveValue('Из шаблона');
    expect(getCalls(DRAFT)).toHaveLength(1);
  });

  it.each([['сохранения', 'Сохранить'], ['отмены', 'Отмена']])(
    '?template= не залипает после %s; openBuilder("new", "x") снимает template',
    async (_case, finish) => {
      serve({ draft: draftOf({ name: 'Из шаблона' }) });
      renderPage('/tasks/board/department/2/automation/rules?edit=new&template=5');
      expect(await screen.findByLabelText('Название')).toHaveValue('Из шаблона');
      await userEvent.click(screen.getByRole('button', { name: finish }));
      await waitFor(() => expect(address()).toBe('/tasks/board/department/2/automation/rules'));

      await userEvent.click(await screen.findByRole('button', { name: 'Создать правило' }));
      expect(await screen.findByRole('button', { name: 'Выбрать, когда срабатывать' })).toBeInTheDocument();
      expect(address()).toBe('/tasks/board/department/2/automation/rules?edit=new');
      await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));

      await userEvent.click(await screen.findByRole('button', { name: /Выполнена — снять «Просрочено»/ }));
      expect(await screen.findByLabelText('Название')).toHaveValue('Выполнена — снять «Просрочено»');
      expect(getCalls(DRAFT)).toHaveLength(1);
    },
  );

  it('openBuilder("new", "x") при template=5 в адресе даёт адрес без template', async () => {
    serve({ items: [] });
    renderPage('/tasks/board/department/2/automation/rules?template=5');
    await userEvent.click(await screen.findByRole('button', { name: /Выполнена — снять «Просрочено»/ }));
    await waitFor(() => expect(address()).toBe('/tasks/board/department/2/automation/rules?edit=new&recipe=done_unmark_overdue'));
    expect(getCalls(DRAFT)).toHaveLength(0);
  });

  it('пометка едет с шагом при переносе и удалении соседа, пропадает с шагом', async () => {
    const draft = draftOf({
      actions: [{ type: 'remove_all_labels' }, { type: 'add_assignee', user_id: null }],
      removed: [{ path: 'actions.1.user_id', ref: 'user', id: 9, required: true }],
    });
    const moved = await openDraftAndReturn(draft);
    const rows = () => screen.getAllByRole('listitem');
    await userEvent.click(within(rows()[1]).getByRole('button', { name: 'Действие выше' }));
    expect(within(rows()[0]).getByRole('button', { name: 'Сотрудник' })).toHaveClass('border-amber-500');
    expect(within(rows()[1]).queryByRole('button', { name: 'Сотрудник' })).not.toBeInTheDocument();
    await save();
    expect(created()).toHaveLength(0);
    moved.unmount();

    vi.clearAllMocks();
    const removedA = await openDraftAndReturn(draft);
    await userEvent.click(within(rows()[0]).getByRole('button', { name: 'Убрать действие' }));
    expect(rows()).toHaveLength(1);
    expect(within(rows()[0]).getByRole('button', { name: 'Сотрудник' })).toHaveClass('border-amber-500');
    await userEvent.click(within(rows()[0]).getByRole('button', { name: 'Убрать действие' }));
    await userEvent.click(screen.getByRole('button', { name: 'Добавить действие' }));
    await userEvent.type(await screen.findByPlaceholderText('Найти по словам…'), 'снять');
    await userEvent.click(await screen.findByRole('option', { name: 'снять все метки' }));
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    removedA.unmount();
  });

  it('необязательное помеченное место едет с шагом при переносе', async () => {
    await openDraft(draftOf({
      actions: [{ type: 'remove_all_labels' }, { type: 'add_checklist', title: 'Приёмка', template_id: null }],
      removed: [{ path: 'actions.1.template_id', ref: 'template', id: 't9', required: true }],
    }));
    const rows = () => screen.getAllByRole('listitem');
    expect(within(rows()[1]).getByRole('combobox', { name: 'Шаблон' })).toHaveClass('border-amber-500');
    await userEvent.click(within(rows()[1]).getByRole('button', { name: 'Действие выше' }));
    expect(within(rows()[0]).getByRole('combobox', { name: 'Шаблон' })).toHaveClass('border-amber-500');
    await save();
    expect(created()).toHaveLength(0);
  });

  it('смена типа помеченного шага — пометки нет', async () => {
    await openDraft(draftOf({
      trigger: { type: 'label_added', label_id: null },
      removed: [{ path: 'trigger.label_id', ref: 'label', id: 9, required: true }],
    }));
    expect(screen.getByRole('combobox', { name: 'Метка' })).toHaveClass('border-amber-500');
    await userEvent.click(screen.getByRole('button', { name: 'Сменить' }));
    await userEvent.type(await screen.findByPlaceholderText('Найти по словам…'), 'добавляют');
    await userEvent.click(await screen.findByRole('option', { name: /когда на карточку добавляют/ }));
    expect(screen.getByRole('combobox', { name: 'Метка' })).not.toHaveClass('border-amber-500');
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    expect(createdBody()?.trigger).toEqual({ type: 'label_added', label_id: null });
  });

  it('тело создания без __required — глубокий обход', async () => {
    await openDraft(draftOf({
      trigger: { type: 'label_added', label_id: null },
      conditions: [{ type: 'has_label', label_id: 4, negate: false }],
      actions: [{ type: 'notify', user_ids: [12], text: 'Готово' }],
      removed: [
        { path: 'trigger.label_id', ref: 'label', id: 9, required: true },
        { path: 'actions.0.user_ids', ref: 'user', id: 9, required: false },
      ],
    }));
    // Первая «Метка» — у триггера (вторая — у условия).
    await userEvent.click(screen.getAllByRole('combobox', { name: 'Метка' })[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'Просрочено' }));
    await save();
    await waitFor(() => expect(created()).toHaveLength(1));
    expect(hasMark(createdBody())).toBe(false);
  });
});

describe('пометки обязательных мест', () => {
  it('missingSlots без __required — как раньше', () => {
    const spec = phraseSpec('trigger', 'label_added')!;
    expect(missingSlots(spec, { label_id: null })).toEqual([]);
    const add = phraseSpec('action', 'add_label')!;
    expect(missingSlots(add, { label_id: null }).map((slot) => slot.name)).toEqual(['label_id']);
    expect(missingSlots(add, { label_id: 4 })).toEqual([]);
  });

  it('incomplete и подсветка Phrase по __required', () => {
    expect(incomplete('trigger', { type: 'label_added', label_id: null, [REQUIRED_MARK]: ['label_id'] })).toBe(true);
    expect(incomplete('trigger', { type: 'label_added', label_id: 5, [REQUIRED_MARK]: ['label_id'] })).toBe(false);
    expect(incomplete('trigger', { type: 'label_added', label_id: null })).toBe(false);

    const marked = render(
      <Phrase role="trigger" mode="edit" highlight="hint" onChange={() => undefined}
        step={{ type: 'label_added', label_id: null, [REQUIRED_MARK]: ['label_id'] }} />,
    );
    expect(screen.getByRole('combobox', { name: 'Метка' })).toHaveClass('border-amber-500');
    marked.unmount();
    render(
      <Phrase role="trigger" mode="edit" highlight="hint" onChange={() => undefined}
        step={{ type: 'label_added', label_id: null }} />,
    );
    expect(screen.getByRole('combobox', { name: 'Метка' })).not.toHaveClass('border-amber-500');
  });
});

/** То же, что `openDraft`, но с возвратом рендера и разделом страницы. */
async function openDraftAndReturn(draft: TemplateDraft, section?: string) {
  serve({ draft });
  const view = renderPage(`/tasks/board/department/2/automation/${section ?? sectionOf(draft.kind)}?edit=new&template=5`);
  await waitFor(() => expect(getCalls(DRAFT)).toHaveLength(1));
  await screen.findByRole('button', { name: 'Сохранить' });
  return view;
}
