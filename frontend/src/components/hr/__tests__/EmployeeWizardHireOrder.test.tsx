/**
 * Шаг «Проверка» мастера: приказ о приёме (волна 3, п.17; спека §2.6
 * AC-1…AC-19). Поиск — по тем же ФИО, что уходят в тело создания; пока он
 * идёт, «Создать» недоступна; найденные приказы — выбор обязателен; итог —
 * тост по состоянию приказа; отказ сервера по выбранному приказу оставляет
 * мастер на «Проверке».
 */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EmployeeFormDialog } from '@/components/hr/EmployeeFormDialog';
import type { DraftSession } from '@/components/hr/employeeWizard/useEmployeeDraft';
import {
  clickButton, clickCreateWhenEnabled, clickNext, pickFromCombobox, typeInto, walkToReview,
} from '@/components/hr/employeeWizard/__tests__/helpers';
import type { EmployeeDraftOut, HireCandidate, HireOrderResult } from '@/types/hr';

vi.setConfig({ testTimeout: 30000 });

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

vi.mock('@/components/hr/ShareEmployeeDialog', () => ({ ShareEmployeeDialog: () => null }));
vi.mock('@/components/hr/EmployeeMatchNotice', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { createEmployeeWithCard, fetchHireCandidates, saveEmployeeDraft } from '@/api/hr';
import { toast } from 'sonner';

const mockCreate = vi.mocked(createEmployeeWithCard);
const mockCandidates = vi.mocked(fetchHireCandidates);
const mockSaveDraft = vi.mocked(saveEmployeeDraft);

const READY: DraftSession = { kind: 'ready', initial: null };
const NAMES = { last_name: 'Иванов', first_name: 'Иван', middle_name: '' };

const order = (over: Partial<HireCandidate> = {}): HireCandidate => ({
  id: 11, candidate_name: 'Иванов Иван', effective_date: '2024-05-01', created_at: '2026-11-15T10:00:00+05:00',
  approval_state: 'draft', registration: null, position_id: 2, position_name: 'Инженер',
  department_id: 1, department_title: 'ИТ', can_link: true, ...over,
});
const REGISTERED = order({ id: 12, approval_state: 'approved', registration: { label: '№ 12-к от 20.11.2026' } });

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

type DialogProps = Partial<React.ComponentProps<typeof EmployeeFormDialog>>;

function renderWizard(props: DialogProps = { draft: READY }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onOpenChange = vi.fn();
  const onCreated = vi.fn();
  const ui = (p: DialogProps) => (
    <MemoryRouter initialEntries={['/hr/employees']}>
      <QueryClientProvider client={client}>
        <EmployeeFormDialog open employee={null} onOpenChange={onOpenChange} onCreated={onCreated} {...p} />
        <LocationProbe />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(ui(props));
  return { ...view, client, onOpenChange, onCreated, rerenderWith: (p: DialogProps) => view.rerender(ui(p)) };
}

const createButton = () => screen.getByRole('button', { name: /^Создать$/ });
const deny = (...pairs: string[]) => (node: string, flag: string) => !pairs.includes(`${node}:${flag}`);
const body = (call = 0) => mockCreate.mock.calls[call]![0] as Record<string, unknown>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  vi.clearAllMocks();
  can.mockImplementation(() => true);
  // Сброс очередей `…Once`, оставшихся от соседних сценариев.
  mockCandidates.mockReset();
  mockCandidates.mockImplementation(async () => []);
  mockCreate.mockReset();
  mockCreate.mockImplementation(async () => ({ id: 99 }) as never);
  mockSaveDraft.mockReset();
  mockSaveDraft.mockImplementation(async () => ({ draft: null }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Мастер — приказ о приёме', () => {
  it('без hr.orders:view — запроса нет, «будет создан…», тело {create: true}', async () => {
    can.mockImplementation(deny('hr.orders:view'));
    renderWizard();
    await walkToReview();
    expect(screen.getByText('Приказ о приёме будет создан и отправлен на согласование')).toBeInTheDocument();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(body().hire_order).toEqual({ create: true });
    expect(mockCandidates).not.toHaveBeenCalled();
  });

  it('статус «Уволен» — запроса нет, «не создаётся»', async () => {
    renderWizard();
    await walkToReview();
    fireEvent.click(screen.getByRole('button', { name: /Приём/ }));
    const trigger = (await screen.findByText(/Активен/)).closest('button')!;
    act(() => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' }); });
    fireEvent.click(await screen.findByRole('option', { name: /Уволен/ }));
    mockCandidates.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Проверка/ }));
    expect(await screen.findByText('Приказ о приёме не создаётся')).toBeInTheDocument();
    await settle();
    expect(mockCandidates).not.toHaveBeenCalled();
  });

  it('запрос с ФИО формы; пустой ответ — «Создать» активна', async () => {
    renderWizard();
    await walkToReview();
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledWith(NAMES));
    expect(await screen.findByText('Приказ о приёме будет создан и отправлен на согласование')).toBeInTheDocument();
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it('клик по текущему шагу «Проверка» не выключает «Создать» и не пишет черновик', async () => {
    renderWizard();
    await walkToReview();
    await waitFor(() => expect(createButton()).toBeEnabled());
    const puts = mockSaveDraft.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { current: 'step' }));
    await settle();
    expect(createButton()).toBeEnabled();
    expect(mockSaveDraft).toHaveBeenCalledTimes(puts);
  });

  it('выбор обязателен: без выбора клик не создаёт', async () => {
    mockCandidates.mockImplementation(async () => [REGISTERED, order()]);
    renderWizard();
    await walkToReview();
    await screen.findAllByRole('radio', { name: /^Связать с этим приказом/ });
    expect(createButton()).toBeDisabled();
    expect(screen.getByText(/Выберите: связать карточку с найденным приказом или создать новый/)).toBeInTheDocument();
    fireEvent.click(createButton());
    await settle();
    expect(mockCreate).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('radio', { name: /^Связать с этим приказом/ })[0]!);
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(body().hire_order).toEqual({ link_id: 12 });
  });

  it('выбор запоминается в момент нажатия: перезапрос списка во время записи черновика не подменяет его на {create: true}', async () => {
    mockCandidates.mockImplementation(async () => [order()]);
    // PUT черновика висит: «Создать» ждёт его (settle) перед POST.
    const put = deferred<never>();
    mockSaveDraft.mockImplementation(() => put.promise);
    const view = renderWizard();
    await walkToReview();
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    // PUT черновика уже в полёте (смена шага или задержка 1 с).
    await waitFor(() => expect(mockSaveDraft).toHaveBeenCalled(), { timeout: 3000 });
    await clickCreateWhenEnabled();
    await settle();
    expect(mockCreate).not.toHaveBeenCalled();

    // Пока settle ждёт PUT, список перезапрашивается — блок на время не готов.
    const refetch = deferred<HireCandidate[]>();
    mockCandidates.mockImplementationOnce(() => refetch.promise);
    await act(async () => { void view.client.refetchQueries({ queryKey: ['hr-hire-candidates'] }); });
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledTimes(2));
    // Окно перерисовано: блок не готов, выбранного приказа в нём сейчас нет.
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Связать с этим приказом/ })).toBeDisabled());
    await settle();

    await act(async () => { put.resolve({ draft: null } as never); });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(body().hire_order).toEqual({ link_id: 11 });
    await act(async () => { refetch.resolve([order()]); });
  });

  it('список кандидатов не перезапрашивается по возврату фокуса', async () => {
    mockCandidates.mockImplementation(async () => [order()]);
    renderWizard();
    await walkToReview();
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    const calls = mockCandidates.mock.calls.length;
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(mockCandidates.mock.calls.length).toBe(calls);
  });

  it('«Создать новый приказ» — тело {create: true}', async () => {
    mockCandidates.mockImplementation(async () => [order()]);
    renderWizard();
    await walkToReview();
    fireEvent.click(await screen.findByRole('radio', { name: 'Создать новый приказ' }));
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(body().hire_order).toEqual({ create: true });
  });

  const result = (over: Partial<HireOrderResult>): HireOrderResult => ({
    id: 12, state: 'pending', linked: false, history_written: false, registration: null, ...over,
  });
  const LABEL = { label: '№ 12-к от 20.11.2026' };

  it.each([
    ['created pending', result({}), 'success', 'Приказ о приёме отправлен на согласование'],
    ['linked pending', result({ linked: true, registration: LABEL }), 'success',
      'Карточка связана с приказом № 12-к от 20.11.2026, он на согласовании'],
    ['linked approved + history', result({ state: 'approved', linked: true, history_written: true }), 'success',
      'Карточка связана с приказом без номера, запись о приёме внесена в кадровую историю'],
    ['linked approved', result({ state: 'approved', linked: true, registration: LABEL }), 'success',
      'Карточка связана с приказом № 12-к от 20.11.2026'],
    ['created approved + history', result({ state: 'approved', history_written: true }), 'success',
      'Приказ о приёме утверждён сразу — маршрут не потребовал решений, запись о приёме внесена в кадровую историю'],
    ['linked rework', result({ state: 'rework', linked: true }), 'warning',
      'Карточка связана с приказом без номера; он на доработке — исправьте и отправьте его на согласование — отправьте из раздела «Кадровые приказы»'],
    ['draft no route', result({ state: 'draft', error: { code: 'route_not_configured', detail: '' } }), 'warning',
      'Приказ о приёме сохранён черновиком: маршрут согласования не настроен — отправьте из раздела «Кадровые приказы»'],
    ['draft disabled', result({ state: 'draft', error: { code: 'service_disabled', detail: '' } }), 'warning',
      'Приказ о приёме сохранён черновиком: согласования выключены — отправьте из раздела «Кадровые приказы»'],
    ['draft unusable', result({ state: 'draft', error: { code: 'route_unusable', detail: '' } }), 'warning',
      'Приказ о приёме сохранён черновиком: отправить не удалось — отправьте из раздела «Кадровые приказы»'],
    ['draft submit failed', result({ state: 'draft', error: { code: 'submit_failed', detail: '' } }), 'warning',
      'Приказ о приёме сохранён черновиком: отправить не удалось — отправьте из раздела «Кадровые приказы»'],
    ['draft no error', result({ state: 'draft' }), 'warning',
      'Приказ о приёме сохранён черновиком: отправить не удалось — отправьте из раздела «Кадровые приказы»'],
    ['pending with error', result({ error: { code: 'submit_failed', detail: '' } }), 'success',
      'Приказ о приёме отправлен на согласование'],
  ] as const)('тосты по всем вариантам п.5, «без номера» и метка без второго «от»: %s', async (_name, hire, kind, text) => {
    mockCreate.mockResolvedValueOnce({ id: 99, hire_order: hire } as never);
    renderWizard();
    await walkToReview();
    await clickCreateWhenEnabled();
    const fn = vi.mocked(toast[kind]);
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    expect(fn.mock.calls[0]![0]).toBe(text);
    expect(String(fn.mock.calls[0]![0])).not.toMatch(/ от .* от /);
  });

  it('без hire_order в ответе — тоста о приказе нет', async () => {
    mockCreate.mockResolvedValueOnce({ id: 99, hire_order: null } as never);
    renderWizard();
    await walkToReview();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    await settle();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('ссылка на приказ только при hr.orders:view', async () => {
    mockCreate.mockResolvedValueOnce({ id: 99, hire_order: result({ id: 12, state: 'draft' }) } as never);
    const first = renderWizard();
    await walkToReview();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const options = vi.mocked(toast.warning).mock.calls[0]![1] as { action: { label: string; onClick: () => void } };
    expect(options.action.label).toBe('Открыть приказ');
    act(() => options.action.onClick());
    expect(screen.getByTestId('location')).toHaveTextContent('/hr/orders/12');
    first.unmount();

    vi.mocked(toast.warning).mockClear();
    can.mockImplementation(deny('hr.orders:view'));
    mockCreate.mockResolvedValueOnce({ id: 99, hire_order: result({ id: 12, state: 'rework', linked: true }) } as never);
    renderWizard();
    await walkToReview();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const [text, noLink] = vi.mocked(toast.warning).mock.calls[0]!;
    expect(String(text)).toMatch(/сообщите ответственному за кадровые приказы$/);
    expect(noLink).toBeUndefined();
  });

  it('409/403 — шаг 7, текст сервера, перезапрос, выбор сброшен, пункты выключены, пока перезапрос в полёте; повторное открытие с кэшем', async () => {
    for (const [status, code, detail] of [
      [409, 'hire_order_unavailable', 'Этот приказ о приёме недоступен для связи — обновите список'],
      [403, 'hire_order_forbidden', 'Связать карточку с приказом может тот, кто ведёт кадровые приказы'],
    ] as const) {
      vi.clearAllMocks();
      mockCandidates.mockImplementation(async () => [order()]);
      mockCreate.mockRejectedValueOnce({ response: { status, data: { detail, code } } });
      const view = renderWizard();
      await walkToReview();
      fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
      const again = deferred<HireCandidate[]>();
      mockCandidates.mockImplementationOnce(() => again.promise);
      await clickCreateWhenEnabled();

      expect(await screen.findByText(detail)).toBeInTheDocument();
      expect(screen.getByText(/^Шаг 7 из 7$/)).toBeInTheDocument();
      await waitFor(() => expect(mockCandidates).toHaveBeenCalledTimes(2));
      // Перезапрос в полёте: прежний пункт виден, но выключен, «Создать» — тоже.
      const radio = screen.getByRole('radio', { name: /^Связать с этим приказом/ });
      expect(radio).toBeDisabled();
      expect(radio).not.toBeChecked();
      expect(createButton()).toBeDisabled();
      expect(view.onOpenChange).not.toHaveBeenCalled();
      expect(view.onCreated).not.toHaveBeenCalled();

      await act(async () => { again.resolve([order({ id: 33 })]); });
      await waitFor(() => expect(screen.getByRole('radio', { name: /^Связать с этим приказом/ }), code).toBeEnabled());
      const fresh = screen.getByRole('radio', { name: /^Связать с этим приказом/ });
      expect(fresh).not.toBeChecked();
      expect(createButton()).toBeDisabled();
      view.unmount();
    }

    // Повторное открытие с тем же ФИО: список из кэша виден, но не выбирается до свежего ответа.
    vi.clearAllMocks();
    mockCandidates.mockImplementation(async () => [order()]);
    const view = renderWizard();
    await walkToReview();
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    view.rerenderWith({ open: false });
    const late = deferred<HireCandidate[]>();
    mockCandidates.mockImplementationOnce(() => late.promise);
    view.rerenderWith({ open: true, draft: READY });
    await walkToReview();
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('radio', { name: /^Связать с этим приказом/ })).toBeDisabled();
    expect(createButton()).toBeDisabled();
    await act(async () => { late.resolve([order()]); });
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Связать с этим приказом/ })).toBeEnabled());
  });

  it('«Продолжить» сразу на «Проверке» — отказа прошлой сессии нет', async () => {
    const detail = 'Этот приказ о приёме недоступен для связи — обновите список';
    mockCandidates.mockImplementation(async () => [order()]);
    mockCreate.mockRejectedValueOnce({ response: { status: 409, data: { detail, code: 'hire_order_unavailable' } } });
    const view = renderWizard();
    await walkToReview();
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    await clickCreateWhenEnabled();
    expect(await screen.findByText(detail)).toBeInTheDocument();

    view.rerenderWith({ open: false });
    const saved: EmployeeDraftOut = {
      step: 7,
      updated_at: '2026-12-01T09:00:00+05:00',
      data: {
        form: {
          user: null, last_name: 'Иванов', first_name: 'Иван', middle_name: null, email: 'ivanov@htq.test',
          phone: null, department: '1', position: '2', date_hired: '2024-05-01', status: 'active', notes: null,
          avatar_url: null, personnel_number: null,
        },
      },
    } as EmployeeDraftOut;
    view.rerenderWith({ open: true, draft: { kind: 'ready', initial: saved } });
    expect(await screen.findByText(/^Шаг 7 из 7$/)).toBeInTheDocument();
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    expect(screen.queryByText(detail)).not.toBeInTheDocument();
  });

  it('после 409 пустой ответ — {create: true}', async () => {
    mockCandidates.mockImplementation(async () => [order()]);
    mockCreate.mockRejectedValueOnce({
      response: { status: 409, data: { detail: 'Отдел или должность приказа не совпадают с карточкой', code: 'hire_order_mismatch' } },
    });
    renderWizard();
    await walkToReview();
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    mockCandidates.mockImplementation(async () => []);
    await clickCreateWhenEnabled();
    expect(await screen.findByText('Отдел или должность приказа не совпадают с карточкой')).toBeInTheDocument();
    expect(await screen.findByText('Приказ о приёме будет создан и отправлен на согласование')).toBeInTheDocument();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    expect(body(1).hire_order).toEqual({ create: true });
  });

  it('prefill — поиск по ФИО кандидата, выбор обязателен', async () => {
    mockCandidates.mockImplementation(async () => [order({ candidate_name: 'Серикбаев Нурлан' })]);
    renderWizard({
      draft: undefined,
      prefill: {
        last_name: 'Серикбаев', first_name: 'Нурлан', email: 'nurlan@example.kz',
        department_id: 1, position_id: 2, hire_date: '2024-05-01',
      },
    });
    for (let i = 0; i < 7 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) await clickNext();
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledWith({ last_name: 'Серикбаев', first_name: 'Нурлан', middle_name: '' }));
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    expect(createButton()).toBeDisabled();
  });

  it('поиск в полёте и смена отчества', async () => {
    const first = deferred<HireCandidate[]>();
    mockCandidates.mockImplementationOnce(() => first.promise);
    renderWizard();
    await walkToReview();
    expect(screen.getByText(/Проверяем, нет ли уже приказа о приёме/)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    fireEvent.click(createButton());
    await settle();
    expect(mockCreate).not.toHaveBeenCalled();
    await act(async () => { first.resolve([REGISTERED, order()]); });
    await screen.findAllByRole('radio', { name: /^Связать с этим приказом/ });
    expect(createButton()).toBeDisabled();
    fireEvent.click(screen.getAllByRole('radio', { name: /^Связать с этим приказом/ })[1]!);
    await waitFor(() => expect(createButton()).toBeEnabled());

    // Вернуться на шаг 2 и поменять отчество — новый запрос, выбор сброшен.
    fireEvent.click(screen.getByRole('button', { name: /ФИО и контакты/ }));
    typeInto(/^Отчество/, 'Петрович');
    const second = deferred<HireCandidate[]>();
    mockCandidates.mockImplementationOnce(() => second.promise);
    fireEvent.click(screen.getByRole('button', { name: /Проверка/ }));
    await waitFor(() => expect(mockCandidates).toHaveBeenLastCalledWith({ ...NAMES, middle_name: 'Петрович' }));
    expect(createButton()).toBeDisabled();
    await act(async () => { second.resolve([order()]); });
    const radio = await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    expect(radio).not.toBeChecked();
    expect(createButton()).toBeDisabled();
  });

  it('ФИО поиска = ФИО тела при имени из учётки', async () => {
    renderWizard();
    await pickFromCombobox(0, /Иванов Иван/);
    await clickNext();
    typeInto(/^Имя/, '');
    for (let i = 0; i < 6 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) {
      if (screen.queryByText(/^Шаг 3 из/)) {
        await pickFromCombobox(0, 'ИТ');
        await pickFromCombobox(1, 'Инженер');
      }
      if (screen.queryByText(/^Шаг 4 из/)) {
        fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: '2024-05-01' } });
      }
      await clickNext();
    }
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledWith({ last_name: 'Иванов', first_name: 'Иван', middle_name: '' }));
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({ last_name: 'Иванов', first_name: 'Иван' });
  });

  it('заготовка мока работает: умолчания → fetchHireCandidates вызван, «Создать» без выбора, тело {create: true}', async () => {
    renderWizard();
    await walkToReview();
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(createButton()).toBeEnabled());
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(body().hire_order).toEqual({ create: true });
  });

  it('без права создания поиска приказов нет', async () => {
    can.mockImplementation(deny('hr.employees:create'));
    renderWizard();
    expect(screen.getByText(/Создавать карточки сотрудников может/)).toBeInTheDocument();
    await settle();
    expect(mockCandidates).not.toHaveBeenCalled();
  });

  it.each(['skip', 'retry'] as const)(
    'поиск упал: «Создать» disabled; «без проверки» — «Создать» активна, тело POST {create: true}; удачный повтор с приказом — пункта нет, без выбора не создаёт (%s)',
    async (path) => {
      mockCandidates.mockImplementationOnce(async () => { throw new Error('500'); });
      renderWizard();
      await walkToReview();
      expect(await screen.findByText('Не удалось проверить, есть ли уже приказ о приёме')).toBeInTheDocument();
      expect(createButton()).toBeDisabled();

      if (path === 'skip') {
        fireEvent.click(screen.getByRole('radio', { name: 'Создать новый приказ без проверки' }));
        expect(screen.getByText(/получится второй — проверьте реестр приказов/)).toBeInTheDocument();
        await clickCreateWhenEnabled();
        await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
        expect(body().hire_order).toEqual({ create: true });
        return;
      }

      mockCandidates.mockImplementationOnce(async () => [order()]);
      await clickButton('Повторить');
      const radio = await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
      expect(screen.queryByRole('radio', { name: 'Создать новый приказ без проверки' })).toBeNull();
      expect(createButton()).toBeDisabled();
      fireEvent.click(createButton());
      await settle();
      expect(mockCreate).not.toHaveBeenCalled();
      fireEvent.click(radio);
      await clickCreateWhenEnabled();
      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
      expect(body().hire_order).toEqual({ link_id: 11 });
    },
  );
});
