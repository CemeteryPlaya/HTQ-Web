/**
 * Подстановки доски в окне «Создать задачу» (ревью 30.11, п.11; спека волны 1
 * §2.6 п.6–7, AC-5…AC-8, AC-11…AC-15).
 *
 * Окно помнит, что подставило само (`applied`), и отличает это от выбора
 * человека: подстановка другой доски заменяет прошлую, нетронутая прошлая
 * без подстановок очищается, правка человека остаётся. Если открытие
 * изменило проект — сбрасываются объект, роудмап и блок; если «Отделы» —
 * руководитель и исполнители. Проверка — по телу `createTask`.
 */
import { act, configure, fireEvent, getConfig, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateTaskModal, type CreateTaskModalProps } from '@/components/tasks/CreateTaskModal';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const tasksApi = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/tasks')>()),
  createTask: tasksApi.create,
  fetchTaskTypes: vi.fn(async () => [
    { id: 1, slug: 'task', name: 'Задача', color: '#3b82f6', is_system: true, created_at: '', updated_at: '',
      managed: false, creatable: true, hint: null },
  ]),
  fetchProjects: vi.fn(async () => [
    { id: 9, name: 'Проект девять', color: '#111111', site_ids: [4] },
    { id: 10, name: 'Проект десять', color: '#222222', site_ids: [] },
  ]),
  fetchSites: vi.fn(async () => [{ id: 4, name: 'Объект четыре', color: '#333333' }]),
  fetchContractors: vi.fn(async () => []),
  fetchContractorWorkers: vi.fn(async () => []),
  fetchRoadmaps: vi.fn(async ({ project_id }: { project_id: number }) => (project_id === 9
    ? [{ id: 31, name: 'Роудмап 31', color: '#444444', site_name: 'Объект четыре', site_block_name: 'Блок' }]
    : [])),
  fetchSiteBlocks: vi.fn(async () => []),
}));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchDepartments: vi.fn(async () => [
    { id: 5, name: 'Отдел пять', is_active: true },
    { id: 7, name: 'Отдел семь', is_active: true },
    { id: 8, name: 'Отдел восемь', is_active: true },
  ]),
  fetchPositions: vi.fn(async () => []),
  fetchEmployees: vi.fn(async ({ department_id }: { department_id: string }) => (department_id === '5'
    ? [{ user_id: 70, full_name: 'Аханов Арман' }, { user_id: 71, full_name: 'Бекова Бота' }]
    : [])),
}));
vi.mock('@/api/client', () => ({ default: { get: vi.fn(async () => ({ data: {} })), post: vi.fn() } }));

type Props = Omit<CreateTaskModalProps, 'open' | 'onOpenChange'>;

/** Окно, которое открывают и закрывают перерендером `open`. */
function mountModal(initial: Props = {}) {
  const onOpenChange = vi.fn();
  const view = renderWithProviders(<CreateTaskModal open={false} onOpenChange={onOpenChange} {...initial} />);
  const set = (open: boolean, props: Props) =>
    view.rerender(<CreateTaskModal open={open} onOpenChange={onOpenChange} {...props} />);
  return {
    ...view,
    /** Открыть с подстановками и дождаться справочников. */
    open: async (props: Props = {}) => {
      set(true, props);
      await screen.findByText('Принадлежность к проекту');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    },
    close: (props: Props = {}) => set(false, props),
  };
}

const popper = () => {
  const all = document.querySelectorAll<HTMLElement>('[data-radix-popper-content-wrapper]');
  return all[all.length - 1];
};

const labelBox = (label: string) => screen.getByText(label, { selector: 'label' }).parentElement as HTMLElement;

function openSelect(trigger: HTMLElement) {
  act(() => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' }); });
}

async function pickOption(trigger: HTMLElement, name: RegExp) {
  openSelect(trigger);
  fireEvent.click(await screen.findByRole('option', { name }));
}

/** Закрытый popover возвращает фокус триггеру следующим тиком: без ожидания
 * этот фокус «снаружи» закрыл бы следующий открытый popover. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

/** Список отделов — popover: открыть, отметить, закрыть повторным нажатием. */
async function toggleDepartments(...names: string[]) {
  const trigger = labelBox('Отделы').querySelector('button') as HTMLElement;
  fireEvent.click(trigger);
  for (const name of names) {
    fireEvent.click(await within(await waitFor(() => popper())).findByText(name));
  }
  fireEvent.click(trigger);
  await settle();
}

async function pickAssignee(name: string) {
  const trigger = labelBox('Исполнители').querySelector('button') as HTMLElement;
  fireEvent.click(trigger);
  fireEvent.click(await within(await waitFor(() => popper())).findByText(name));
  fireEvent.click(trigger);
  await settle();
}

async function pickSupervisor(name: RegExp) {
  const trigger = labelBox('Супервизор').querySelector('[role="combobox"]') as HTMLElement;
  await waitFor(() => expect(trigger).toBeEnabled());
  await pickOption(trigger, name);
}

async function pickProject(name: RegExp) {
  const trigger = labelBox('Принадлежность к проекту').querySelector('[role="combobox"]') as HTMLElement;
  await pickOption(trigger, name);
}

async function pickRoadmap() {
  const trigger = await waitFor(() => labelBox('Роудмап').querySelector('[role="combobox"]') as HTMLElement);
  await pickOption(trigger, /Роудмап 31/);
}

async function pickSite() {
  await pickOption(labelBox('Объект').querySelector('[role="combobox"]') as HTMLElement, /^Объект четыре$/);
}

/** Заполнить заголовок, нажать «Создать» и вернуть тело запроса. */
async function create(summary = 'Новая задача'): Promise<Record<string, unknown>> {
  const before = tasksApi.create.mock.calls.length;
  fireEvent.change(screen.getByPlaceholderText('Краткое описание задачи'), { target: { value: summary } });
  fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
  await waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(before + 1));
  return tasksApi.create.mock.calls[before][0] as Record<string, unknown>;
}

const PEOPLE = ['assignees', 'assignee_id', 'supervisor_id'];

/**
 * Запас по времени — НАМЕРЕННО, как `LAZY_ROUTE_TIMEOUT` в
 * `ConferenceHistory.test.tsx`. Каждый тест здесь — несколько открытий
 * полного окна «Создать задачу» (справочники, Radix Select и Popover, отправка
 * формы): без нагрузки самые долгие идут 1,7–2,3 с, а в полном
 * `npx vitest run`, где рядом в параллель идут сотни файлов, тот же тест
 * выходил за штатные 5 с vitest и за 1 с ожидания `findBy…`/`waitFor`.
 * Это не маскировка зависания: каждое ожидание по-прежнему ждёт конкретный
 * текст или вызов, просто дольше.
 */
const TEST_TIMEOUT_MS = 20_000;
const ASYNC_UTIL_TIMEOUT_MS = 4_000;

let defaultAsyncUtilTimeout: number;
beforeAll(() => {
  defaultAsyncUtilTimeout = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: ASYNC_UTIL_TIMEOUT_MS });
});
afterAll(() => {
  configure({ asyncUtilTimeout: defaultAsyncUtilTimeout });
});

beforeEach(() => {
  vi.clearAllMocks();
  tasksApi.create.mockResolvedValue({ id: 50 });
});

describe('CreateTaskModal — подстановки доски', { timeout: TEST_TIMEOUT_MS }, () => {
  it('подстановка другой доски заменяет прошлую', async () => {
    const modal = mountModal();
    await modal.open({ defaultDepartment: 5 });
    modal.close({ defaultDepartment: 5 });
    await modal.open({ defaultDepartment: 7 });
    expect((await create()).department_ids).toEqual([7]);
  });

  it('без подстановок нетронутая прошлая очищается, выбор человека остаётся', async () => {
    const first = mountModal();
    await first.open({ defaultDepartment: 5 });
    first.close({ defaultDepartment: 5 });
    await first.open({});
    expect(await create()).not.toHaveProperty('department_ids');
    first.unmount();

    const second = mountModal();
    await second.open({ defaultDepartment: 5 });
    await toggleDepartments('Отдел пять', 'Отдел восемь');
    second.close({ defaultDepartment: 5 });
    await second.open({});
    expect((await create()).department_ids).toEqual([8]);
    second.unmount();

    const third = mountModal();
    await third.open({ defaultProject: 9 });
    third.close({ defaultProject: 9 });
    await third.open({});
    expect(await create()).not.toHaveProperty('project');
  });

  it('черновик названия переживает смену доски', async () => {
    const modal = mountModal();
    await modal.open({ defaultDepartment: 5 });
    fireEvent.change(screen.getByPlaceholderText('Краткое описание задачи'), { target: { value: 'Черновик' } });
    modal.close({ defaultDepartment: 5 });
    await modal.open({ defaultDepartment: 7 });
    expect(screen.getByPlaceholderText('Краткое описание задачи')).toHaveValue('Черновик');
  });

  it('после создания перечитывается доска', async () => {
    const modal = mountModal();
    const invalidate = vi.spyOn(modal.queryClient, 'invalidateQueries');
    await modal.open({ defaultDepartment: 5 });
    await create();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tasks', 'board'] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['hr-tasks'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['hr-projects'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['recruitment'] });
  });

  it('Ctrl+K после доски проекта не тянет её роудмап и объект', async () => {
    const modal = mountModal();
    await modal.open({ defaultProject: 9 });
    await pickRoadmap();
    await pickSite();
    modal.close({ defaultProject: 9 });
    await modal.open({});
    const payload = await create();
    for (const key of ['project', 'roadmap', 'site', 'site_block']) expect(payload).not.toHaveProperty(key);
  });

  it('смена проекта сбрасывает роудмап и объект, тот же проект — нет', async () => {
    const first = mountModal();
    await first.open({ defaultProject: 9 });
    await pickRoadmap();
    first.close({ defaultProject: 9 });
    await first.open({ defaultProject: 10 });
    const payload = await create();
    expect(payload.project).toBe(10);
    expect(payload).not.toHaveProperty('roadmap');
    expect(payload).not.toHaveProperty('site');
    first.unmount();

    const second = mountModal();
    await second.open({ defaultProject: 9 });
    await pickRoadmap();
    second.close({ defaultProject: 9 });
    await second.open({ defaultProject: 9 });
    expect(await create()).toMatchObject({ project: 9, roadmap: 31 });
  });

  it('смена отдела сбрасывает людей, тот же отдел — нет', async () => {
    const first = mountModal();
    await first.open({ defaultDepartment: 5 });
    await pickAssignee('Аханов Арман');
    await pickSupervisor(/Бекова Бота/);
    first.close({ defaultDepartment: 5 });
    await first.open({ defaultDepartment: 7 });
    const payload = await create();
    expect(payload.department_ids).toEqual([7]);
    for (const key of PEOPLE) expect(payload).not.toHaveProperty(key);
    first.unmount();

    const second = mountModal();
    await second.open({ defaultDepartment: 5 });
    await pickAssignee('Аханов Арман');
    second.close({ defaultDepartment: 5 });
    await second.open({ defaultDepartment: 5 });
    expect((await create()).assignees).toEqual([{ user_id: 70, role: 'primary' }]);
  });

  it('повторное открытие с той же доски не сбрасывает правку человека', async () => {
    // (а) к подстановке добавлен отдел, выбран исполнитель — повтор с той же доски.
    const a = mountModal();
    await a.open({ defaultDepartment: 5 });
    await toggleDepartments('Отдел семь');
    await pickAssignee('Аханов Арман');
    a.close({ defaultDepartment: 5 });
    await a.open({ defaultDepartment: 5 });
    expect(await create()).toMatchObject({ department_ids: [5, 7], assignees: [{ user_id: 70, role: 'primary' }] });
    a.unmount();

    // (б) человек сменил проект доски — повтор с той же доски его не возвращает.
    const b = mountModal();
    await b.open({ defaultProject: 9 });
    await pickProject(/Проект десять/);
    b.close({ defaultProject: 9 });
    await b.open({ defaultProject: 9 });
    expect((await create()).project).toBe(10);
    b.unmount();

    // (в) подстановка уже среди выбранных — ничего не меняется.
    const c = mountModal();
    await c.open({ defaultDepartment: 5 });
    await toggleDepartments('Отдел семь');
    await pickAssignee('Аханов Арман');
    c.close({ defaultDepartment: 5 });
    await c.open({ defaultDepartment: 7 });
    expect(await create()).toMatchObject({ department_ids: [5, 7], assignees: [{ user_id: 70, role: 'primary' }] });
    c.unmount();

    // (г) контроль: подстановки среди выбранных нет — замена и сброс людей.
    const d = mountModal();
    await d.open({ defaultDepartment: 5 });
    await toggleDepartments('Отдел семь');
    await pickAssignee('Аханов Арман');
    d.close({ defaultDepartment: 5 });
    await d.open({ defaultDepartment: 8 });
    const payload = await create();
    expect(payload.department_ids).toEqual([8]);
    for (const key of PEOPLE) expect(payload).not.toHaveProperty(key);
  });

  it('вторая задача подряд с той же доски снова получает отдел и проект', async () => {
    const a = mountModal();
    await a.open({ defaultDepartment: 5 });
    expect((await create('Первая')).department_ids).toEqual([5]);
    a.close({ defaultDepartment: 5 });
    await a.open({ defaultDepartment: 5 });
    expect((await create('Вторая')).department_ids).toEqual([5]);
    a.unmount();

    const b = mountModal();
    await b.open({ defaultParent: 1, defaultProject: 9 });
    expect(await create('Первая')).toMatchObject({ project: 9, parent: 1 });
    b.close({ defaultParent: 1, defaultProject: 9 });
    await b.open({ defaultParent: 1, defaultProject: 9 });
    expect(await create('Вторая')).toMatchObject({ project: 9, parent: 1 });
  });

  it('роудмап уходит только с проектом', async () => {
    const first = mountModal();
    await first.open({});
    fireEvent.click(screen.getByRole('radio', { name: 'Привязать к проекту' }));
    await pickProject(/Проект девять/);
    await pickRoadmap();
    fireEvent.click(screen.getByRole('radio', { name: 'Свободная задача' }));
    const standalone = await create();
    expect(standalone).not.toHaveProperty('project');
    expect(standalone).not.toHaveProperty('roadmap');
    first.unmount();

    const second = mountModal();
    await second.open({});
    fireEvent.click(screen.getByRole('radio', { name: 'Привязать к проекту' }));
    await pickProject(/Проект девять/);
    await pickRoadmap();
    expect(await create()).toMatchObject({ project: 9, roadmap: 31 });
  });

  it('подзадача следующей задачи не тянет проект прошлой', async () => {
    const modal = mountModal();
    await modal.open({ defaultParent: 1, defaultProject: 9 });
    await pickRoadmap();
    modal.close({ defaultParent: 1, defaultProject: 9 });
    modal.close({ defaultParent: 2, defaultProject: undefined });
    await modal.open({ defaultParent: 2, defaultProject: undefined });
    const payload = await create();
    expect(payload.parent).toBe(2);
    expect(payload).not.toHaveProperty('project');
    expect(payload).not.toHaveProperty('roadmap');
  });

  it('подзадача без первого открытия: проект из начального состояния не остаётся', async () => {
    // Так монтирует окно карточка задачи (HRTaskDetail): после загрузки, с
    // проектом задачи в начальном состоянии формы. Переход на задачу без
    // проекта (из кэша, без перемонтирования) — и только потом «Подзадача».
    const modal = mountModal({ defaultParent: 1, defaultProject: 9 });
    modal.close({ defaultParent: 2, defaultProject: undefined });
    await modal.open({ defaultParent: 2, defaultProject: undefined });
    const payload = await create();
    expect(payload.parent).toBe(2);
    expect(payload).not.toHaveProperty('project');
  });

  it('отдел из начального состояния уходит, если открытие его не подставило', async () => {
    const modal = mountModal({ defaultDepartment: 5 });
    modal.close({});
    await modal.open({});
    const payload = await create();
    expect(payload).not.toHaveProperty('department_ids');
  });
});
