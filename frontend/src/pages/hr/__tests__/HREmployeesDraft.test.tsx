/**
 * Черновик нового сотрудника на странице «Сотрудники» (волна 3, п.16; спека
 * §2.5 п.6, AC-22…AC-27, AC-31…AC-36): черновик читает страница, мастер
 * открывается только после ответа и получает снимок сессии; плашка в списке,
 * выбор «Продолжить / Начать заново», кнопки выключены, пока черновик
 * сохраняется или перечитывается.
 */
import React from 'react';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HREmployees from '@/pages/hr/HREmployees';
import { DRAFT_QUERY_KEY, DRAFT_SAVE_KEY } from '@/components/hr/employeeWizard/useEmployeeDraft';
import {
  clickBack, clickButton, clickCreateWhenEnabled, clickNext, pickFromCombobox, progressText, typeInto,
} from '@/components/hr/employeeWizard/__tests__/helpers';
import type { EmployeeDraftOut } from '@/types/hr';

vi.setConfig({ testTimeout: 20000 });

const can = vi.fn<(node: string, flag: string) => boolean>();

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    company: 'demo',
    level: () => 'admin',
    atLeast: () => true,
    scope: () => ({ kind: 'company', id: null }),
    depth: () => ['view', 'create', 'edit', 'delete'],
    can: (node: string, flag: string) => can(node, flag),
    pageHidden: () => false,
    subordinateCompanies: [],
    inheritedFrom: [],
    isLoading: false,
    isError: false,
    refetch: () => {},
  }),
}));

vi.mock('@/api/hr', () => ({
  fetchEmployees: vi.fn(async () => []),
  deleteEmployee: vi.fn(),
  fetchDepartments: vi.fn(async () => [{ id: 1, name: 'ИТ' }]),
  fetchPositions: vi.fn(async () => [{ id: 2, title: 'Инженер', department_id: 1 }]),
  fetchEmployeeUsers: vi.fn(async () => [
    { id: 7, full_name: 'Иванов Иван', email: 'ivanov@htq.test', first_name: 'Иван', last_name: 'Иванов' },
  ]),
  fetchCardT2: vi.fn(async () => ({})),
  createEmployeeWithCard: vi.fn(async () => ({ id: 99 })),
  updateEmployeeWithCard: vi.fn(),
  createDepartment: vi.fn(),
  createPosition: vi.fn(),
  createEmployeeUser: vi.fn(),
  fetchUserPrefill: vi.fn(async () => ({
    id: 7, full_name: 'Иванов Иван', email: 'ivanov@htq.test', first_name: 'Иван', last_name: 'Иванов',
    phone: '', bio: '', avatar_url: '',
  })),
  fetchEmployeeDraft: vi.fn(async () => ({ draft: null })),
  saveEmployeeDraft: vi.fn(async () => ({ draft: null })),
  deleteEmployeeDraft: vi.fn(async () => undefined),
  fetchHireCandidates: vi.fn(async () => []),
}));

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
vi.mock('@/components/hr/ShareEmployeeDialog', () => ({ ShareEmployeeDialog: () => null }));
vi.mock('@/components/hr/EmployeeBulkImportDialog', () => ({ default: () => null }));
vi.mock('@/components/hr/EmployeeMatchNotice', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  createEmployeeWithCard, deleteEmployeeDraft, fetchEmployeeDraft, saveEmployeeDraft,
} from '@/api/hr';
import { toast } from 'sonner';

const mockFetchDraft = vi.mocked(fetchEmployeeDraft);
const mockSave = vi.mocked(saveEmployeeDraft);
const mockDelete = vi.mocked(deleteEmployeeDraft);
const mockCreate = vi.mocked(createEmployeeWithCard);

const draft = (step: number, lastName: string, over: Partial<EmployeeDraftOut['data']['form']> = {}): EmployeeDraftOut => ({
  step,
  updated_at: '2026-12-01T09:00:00+05:00',
  data: {
    form: {
      user: null, last_name: lastName, first_name: 'Иван', middle_name: null, email: 'ivanov@htq.test',
      phone: null, department: '1', position: '2', date_hired: '2026-12-01', status: 'active', notes: null,
      avatar_url: null, personnel_number: null, ...over,
    },
  },
});

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function renderPage(route = '/hr/employees') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <HREmployees />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const deny = (...pairs: string[]) => (node: string, flag: string) => !pairs.includes(`${node}:${flag}`);
const addButton = () => screen.findByRole('button', { name: /Добавить сотрудника|Проверяем черновик/ });
const banner = () => screen.queryByText(/Есть незавершённый черновик сотрудника/);
const bannerButton = (name: RegExp) => {
  const region = banner()!.closest('[role="status"]') as HTMLElement;
  return Array.from(region.querySelectorAll('button')).find((b) => name.test(b.textContent ?? ''))!;
};

beforeEach(() => {
  vi.clearAllMocks();
  can.mockImplementation(() => true);
  mockFetchDraft.mockResolvedValue({ draft: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HREmployees — черновик', () => {
  it('плашка, выбор «Продолжить / Начать заново», шаг 3', async () => {
    mockFetchDraft.mockResolvedValue({ draft: draft(3, 'Иванов') });
    const view = renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    expect(banner()!.textContent).toMatch(/изменён \d{2}\.\d{2}\.2026 \d{2}:\d{2}/);

    fireEvent.click(await addButton());
    expect(await screen.findByRole('button', { name: /Продолжить черновик \(шаг 3, изменён/ })).toBeInTheDocument();
    await clickButton(/^Начать заново$/);
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(progressText()).toBe('Шаг 1 из 7'));
    await clickNext();
    expect(screen.getByLabelText(/^Фамилия/)).toHaveValue('');
    view.unmount();

    mockFetchDraft.mockResolvedValue({ draft: draft(3, 'Иванов') });
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(await addButton());
    await clickButton(/Продолжить черновик/);
    await waitFor(() => expect(progressText()).toBe('Шаг 3 из 7'));
    await waitFor(() => expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('ИТ'));
    await clickBack();
    expect(screen.getByLabelText(/^Фамилия/)).toHaveValue('Иванов');
  });

  it('кнопки плашки выключены, пока PUT в полёте', async () => {
    mockFetchDraft.mockResolvedValue({ draft: draft(2, 'Иванов') });
    const pending = deferred<{ draft: null }>();
    mockSave.mockImplementation(() => pending.promise);
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(bannerButton(/^Продолжить$/));
    await waitFor(() => expect(progressText()).toBe('Шаг 2 из 7'));
    typeInto(/^Фамилия/, 'Петров');
    await clickButton(/^Свернуть$/);
    expect(mockSave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull());
    expect(bannerButton(/^Продолжить$/)).toBeDisabled();
    expect(bannerButton(/^Удалить$/)).toBeDisabled();
    await act(async () => { pending.resolve({ draft: null }); });
    await waitFor(() => expect(bannerButton(/^Продолжить$/)).toBeEnabled());
    expect(bannerButton(/^Удалить$/)).toBeEnabled();
  });

  it('«Добавить сотрудника» ждёт PUT и перечитывания после «Свернуть» — новый мастер не затирает свёрнутый черновик', async () => {
    const pending = deferred<{ draft: null }>();
    mockSave.mockImplementation(() => pending.promise);
    const reread = deferred<{ draft: EmployeeDraftOut | null }>();
    mockFetchDraft.mockResolvedValueOnce({ draft: null });
    mockFetchDraft.mockImplementationOnce(() => reread.promise);
    renderPage();
    const add = await screen.findByRole('button', { name: /Добавить сотрудника/ });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    await clickNext();
    typeInto(/^Фамилия/, 'Петров');
    await clickButton(/^Свернуть$/);
    expect(mockSave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull());

    // PUT в полёте: в кэше ещё {draft: null}, но кнопка выключена и клик мастер не открывает.
    const busy = await addButton();
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull();

    await act(async () => { pending.resolve({ draft: null }); });
    await waitFor(() => expect(mockFetchDraft).toHaveBeenCalledTimes(2));
    expect(await addButton()).toBeDisabled();
    await act(async () => { reread.resolve({ draft: draft(2, 'Петров') }); });
    await waitFor(() => expect(banner()).toBeInTheDocument());
    const ready = await addButton();
    await waitFor(() => expect(ready).toBeEnabled());
    fireEvent.click(ready);
    // Черновик теперь на сервере — тот же выбор, а не пустой мастер.
    expect(await screen.findByRole('button', { name: /Продолжить черновик/ })).toBeInTheDocument();
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it('?action=new ждёт PUT черновика в полёте', async () => {
    const put = deferred<unknown>();
    mockFetchDraft.mockResolvedValueOnce({ draft: null });
    mockFetchDraft.mockResolvedValue({ draft: draft(2, 'Петров') });
    // PUT, начатый прошлым открытием мастера: в кэше ещё {draft: null}.
    function InFlightSave() {
      const save = useMutation({ mutationKey: DRAFT_SAVE_KEY, mutationFn: () => put.promise });
      const { mutate } = save;
      React.useEffect(() => { mutate(); }, [mutate]);
      return null;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/hr/employees?action=new']}>
          <InFlightSave />
          <HREmployees />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mockFetchDraft).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('?action=new');

    await act(async () => {
      put.resolve(null);
      await client.invalidateQueries({ queryKey: DRAFT_QUERY_KEY });
    });
    expect(await screen.findByRole('button', { name: /Продолжить черновик \(шаг 2,/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(''));
  });

  it('шаг без права — ближайший предыдущий видимый', async () => {
    mockFetchDraft.mockResolvedValue({ draft: draft(6, 'Иванов') });
    can.mockImplementation(deny('hr.employees.passport:view'));
    const view = renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(await addButton());
    await clickButton(/Продолжить черновик \(шаг 5,/);
    await waitFor(() => expect(progressText()).toBe('Шаг 5 из 6'));
    expect(screen.getByLabelText(/Оклад|Зарплата/)).toBeInTheDocument();
    view.unmount();

    can.mockImplementation(deny('hr.employees.passport:view', 'hr.employees.salary:view'));
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(await addButton());
    await clickButton(/Продолжить черновик \(шаг 4,/);
    await waitFor(() => expect(progressText()).toBe('Шаг 4 из 5'));
  });

  it('без права создания черновик не запрашивается', async () => {
    can.mockImplementation(deny('hr.employees:create'));
    renderPage();
    await waitFor(() => expect(screen.getByText('Сотрудники')).toBeInTheDocument());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(mockFetchDraft).not.toHaveBeenCalled();
    expect(banner()).toBeNull();
    expect(screen.queryByRole('button', { name: /Добавить сотрудника/ })).toBeNull();
  });

  it('?action=new при черновике — тот же выбор', async () => {
    mockFetchDraft.mockResolvedValue({ draft: draft(3, 'Иванов') });
    renderPage('/hr/employees?action=new');
    expect(await screen.findByRole('button', { name: /Продолжить черновик \(шаг 3,/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Начать заново$/ })).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('');
  });

  it('после создания плашка исчезает сразу, не дожидаясь перечитывания черновика', async () => {
    mockFetchDraft.mockResolvedValueOnce({ draft: draft(3, 'Иванов') });
    // Перечитывание после создания не отвечает: плашку гасит сам ответ создания.
    mockFetchDraft.mockImplementation(() => (mockCreate.mock.calls.length
      ? new Promise(() => {})
      : Promise.resolve({ draft: draft(3, 'Иванов') })));
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(bannerButton(/^Продолжить$/));
    await waitFor(() => expect(progressText()).toBe('Шаг 3 из 7'));
    for (let i = 0; i < 5 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) await clickNext();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect((mockCreate.mock.calls[0]![0] as Record<string, unknown>).discard_draft).toBe(true);
    await waitFor(() => expect(banner()).toBeNull());
  });

  it('мастер ждёт чтения черновика', async () => {
    const read = deferred<{ draft: EmployeeDraftOut | null }>();
    mockFetchDraft.mockImplementation(() => read.promise);
    renderPage('/hr/employees?action=new');
    const button = await screen.findByRole('button', { name: /Проверяем черновик/ });
    expect(button).toBeDisabled();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Продолжить черновик/ })).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('?action=new');

    await act(async () => { read.resolve({ draft: draft(3, 'Иванов') }); });
    expect(await screen.findByRole('button', { name: /Продолжить черновик \(шаг 3,/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(''));
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('чтение упало — черновик не ведётся', async () => {
    mockFetchDraft.mockRejectedValue(new Error('500'));
    renderPage();
    const button = await screen.findByRole('button', { name: /Добавить сотрудника/ });
    await waitFor(() => expect(button).toBeEnabled());
    expect(banner()).toBeNull();
    fireEvent.click(button);
    expect(await screen.findByText(/Черновик сейчас недоступен/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Свернуть$/ })).toBeNull();
    await clickNext();
    typeInto(/^Фамилия/, 'Иванов');
    typeInto(/^Имя/, 'Иван');
    typeInto(/^Email/, 'ivanov@htq.test');
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
    await clickNext();
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();
    const date = document.querySelector('input[type="date"]')!;
    fireEvent.change(date, { target: { value: '2026-12-01' } });
    for (let i = 0; i < 4 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) await clickNext();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect((mockCreate.mock.calls[0]![0] as Record<string, unknown>).discard_draft).toBeUndefined();
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('чтение упало: закрытие крестиком ничего не пишет и не удаляет', async () => {
    mockFetchDraft.mockRejectedValue(new Error('500'));
    renderPage();
    const button = await screen.findByRole('button', { name: /Добавить сотрудника/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await clickNext();
    typeInto(/^Фамилия/, 'Иванов');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull());
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('«Начать заново»: ошибка DELETE — мастер не открыт; успех — пустой мастер, PUT после правки', async () => {
    mockFetchDraft.mockResolvedValue({ draft: draft(3, 'Иванов') });
    mockDelete.mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(await addButton());
    await clickButton(/^Начать заново$/);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не удалось удалить черновик', undefined));
    expect(screen.queryByText(/^Шаг \d+ из \d+$/)).toBeNull();

    await waitFor(() => expect(screen.getByRole('button', { name: /^Начать заново$/ })).toBeEnabled());
    await clickButton(/^Начать заново$/);
    await waitFor(() => expect(progressText()).toBe('Шаг 1 из 7'));
    await clickNext();
    typeInto(/^Фамилия/, 'Петров');
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(mockSave.mock.calls[0]![0].data.form.last_name).toBe('Петров');
  });

  it('после «Свернуть» кнопки ждут перечитывания и открывают второй ответ', async () => {
    mockFetchDraft.mockResolvedValueOnce({ draft: draft(2, 'Иванов') });
    const reread = deferred<{ draft: EmployeeDraftOut | null }>();
    mockFetchDraft.mockImplementationOnce(() => reread.promise);
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(bannerButton(/^Продолжить$/));
    await waitFor(() => expect(progressText()).toBe('Шаг 2 из 7'));
    typeInto(/^Фамилия/, 'Петров');
    await clickButton(/^Свернуть$/);
    await waitFor(() => expect(mockFetchDraft).toHaveBeenCalledTimes(2));
    expect(bannerButton(/^Продолжить$/)).toBeDisabled();
    expect(bannerButton(/^Удалить$/)).toBeDisabled();

    await act(async () => { reread.resolve({ draft: draft(2, 'Петров') }); });
    await waitFor(() => expect(bannerButton(/^Продолжить$/)).toBeEnabled());
    fireEvent.click(bannerButton(/^Продолжить$/));
    await waitFor(() => expect(screen.getByLabelText(/^Фамилия/)).toHaveValue('Петров'));
  });

  it('перечитывание посреди сеанса не меняет мастер', async () => {
    mockFetchDraft.mockResolvedValueOnce({ draft: draft(2, 'Иванов') });
    mockFetchDraft.mockResolvedValue({ draft: draft(5, 'Сидоров') });
    renderPage();
    await waitFor(() => expect(banner()).toBeInTheDocument());
    fireEvent.click(bannerButton(/^Продолжить$/));
    await waitFor(() => expect(progressText()).toBe('Шаг 2 из 7'));
    typeInto(/^Фамилия/, 'Петров');
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await waitFor(() => expect(mockFetchDraft).toHaveBeenCalledTimes(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(progressText()).toBe('Шаг 2 из 7');
    expect(screen.getByLabelText(/^Фамилия/)).toHaveValue('Петров');

    await clickNext();
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.calls[1]![0].step).toBe(3);
    expect(mockSave.mock.calls[1]![0].data.form.last_name).toBe('Петров');
  });

  it('имя из учётки засчитывается, тело и ФИО совпадают', async () => {
    renderPage();
    const button = await screen.findByRole('button', { name: /Добавить сотрудника/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await pickFromCombobox(0, /Иванов Иван/);
    await clickNext();
    typeInto(/^Имя/, '');
    await clickNext();
    expect(progressText()).toBe('Шаг 3 из 7');
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();
    fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: '2026-12-01' } });
    for (let i = 0; i < 4 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) await clickNext();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ first_name: 'Иван', last_name: 'Иванов' });
  });
});
