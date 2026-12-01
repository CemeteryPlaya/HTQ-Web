/**
 * Мастер создания сотрудника (волна 3, п.16; спека §2.5 AC-2…AC-21, AC-28,
 * AC-30, AC-37): шаги и прогресс, проверка шагов, черновик на сервере —
 * когда пишется и когда нет, заморозка перед созданием и удалением, закрытие
 * после успеха, утечки в консоль и хранилища, экран без права создания.
 *
 * Кнопку «Создать» тесты нажимают только через `clickCreateWhenEnabled`
 * (правило спеки §2.5): после R3.6 она ждёт поиска приказа о приёме.
 */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EmployeeFormDialog } from '@/components/hr/EmployeeFormDialog';
import type { DraftSession } from '@/components/hr/employeeWizard/useEmployeeDraft';
import {
  clickBack, clickButton, clickCreateWhenEnabled, clickNext, fillContacts, fillHireDate,
  pickFromCombobox, progressText, typeInto, walkToReview,
} from '@/components/hr/employeeWizard/__tests__/helpers';
import type { EmployeeDraftOut } from '@/types/hr';

// Сценарии проходят мастер целиком и местами ждут задержку автосохранения.
vi.setConfig({ testTimeout: 20000 });

const can = vi.fn<(node: string, flag: string) => boolean>();
const perms = vi.hoisted(() => ({ isLoading: false }));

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
    isLoading: perms.isLoading,
    isError: false,
    refetch: () => {},
  }),
}));

vi.mock('@/api/hr', () => ({
  fetchDepartments: vi.fn(async () => [{ id: 1, name: 'ИТ' }]),
  fetchPositions: vi.fn(async () => [{ id: 2, title: 'Инженер', department_id: 1 }]),
  fetchEmployeeUsers: vi.fn(async () => [
    { id: 7, full_name: 'Иванов Иван', email: 'ivanov@htq.test', first_name: 'Иван', last_name: 'Иванов', patronymic: 'Петрович' },
  ]),
  fetchCardT2: vi.fn(async () => ({})),
  createEmployeeWithCard: vi.fn(async () => ({ id: 99 })),
  updateEmployeeWithCard: vi.fn(async () => ({ id: 42 })),
  createDepartment: vi.fn(),
  createPosition: vi.fn(),
  createEmployeeUser: vi.fn(),
  fetchUserPrefill: vi.fn(async () => ({
    id: 7, full_name: 'Иванов Иван', email: 'ivanov@htq.test', first_name: 'Иван', last_name: 'Иванов',
    patronymic: 'Петрович', phone: '', bio: '', avatar_url: '',
  })),
  fetchEmployeeDraft: vi.fn(async () => ({ draft: null })),
  saveEmployeeDraft: vi.fn(async () => ({ draft: null })),
  deleteEmployeeDraft: vi.fn(async () => undefined),
  fetchHireCandidates: vi.fn(async () => []),
}));

vi.mock('@/components/hr/ShareEmployeeDialog', () => ({ ShareEmployeeDialog: () => null }));
vi.mock('@/components/hr/EmployeeMatchNotice', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  createEmployeeWithCard, deleteEmployeeDraft, fetchDepartments, fetchEmployeeDraft, fetchEmployeeUsers,
  fetchPositions, saveEmployeeDraft,
} from '@/api/hr';
import { toast } from 'sonner';

const mockCreate = vi.mocked(createEmployeeWithCard);
const mockSave = vi.mocked(saveEmployeeDraft);
const mockDelete = vi.mocked(deleteEmployeeDraft);

const READY: DraftSession = { kind: 'ready', initial: null };

const savedDraft = (over: Partial<EmployeeDraftOut> = {}): EmployeeDraftOut => ({
  step: 3,
  updated_at: '2026-12-01T09:00:00+05:00',
  data: {
    form: {
      user: null, last_name: 'Иванов', first_name: 'Иван', middle_name: null, email: 'ivanov@htq.test',
      phone: null, department: '1', position: '2', date_hired: null, status: 'active', notes: null,
      avatar_url: null, personnel_number: null,
    },
  },
  ...over,
});

type DialogProps = Partial<React.ComponentProps<typeof EmployeeFormDialog>>;

function renderWizard(props: DialogProps = { draft: READY }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onOpenChange = vi.fn();
  const ui = (p: DialogProps) => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <EmployeeFormDialog open employee={null} onOpenChange={onOpenChange} {...p} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(ui(props));
  return { ...view, client, onOpenChange, rerenderWith: (p: DialogProps) => view.rerender(ui(p)) };
}

const deny = (...pairs: string[]) => (node: string, flag: string) => !pairs.includes(`${node}:${flag}`);
const stepButtons = () => within(screen.getByRole('list', { name: 'Шаги мастера' })).getAllByRole('button');
const stepButton = (name: RegExp) => within(screen.getByRole('list', { name: 'Шаги мастера' })).getByRole('button', { name });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const tick = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.clearAllMocks();
  can.mockImplementation(() => true);
  perms.isLoading = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Мастер — шаги и проверка', () => {
  it('7 шагов, «Шаг 1 из 7», 14 %; без паспорта — 6; без обоих — 5', () => {
    const first = renderWizard();
    expect(progressText()).toBe('Шаг 1 из 7');
    expect(screen.getByText('14 %')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '14');
    expect(stepButtons()).toHaveLength(7);
    first.unmount();

    can.mockImplementation(deny('hr.employees.passport:view'));
    const second = renderWizard();
    expect(progressText()).toBe('Шаг 1 из 6');
    expect(stepButtons().map((b) => b.textContent)).toContain('5Финансы');
    expect(screen.queryByRole('button', { name: /Личные данные Т-2/ })).toBeNull();
    second.unmount();

    can.mockImplementation(deny('hr.employees.passport:view', 'hr.employees.salary:edit'));
    renderWizard();
    expect(progressText()).toBe('Шаг 1 из 5');
    expect(screen.queryByRole('button', { name: /Финансы/ })).toBeNull();
  });

  it('«Далее» с ошибками остаётся, без — следующий шаг', async () => {
    renderWizard();
    await clickNext();
    expect(progressText()).toBe('Шаг 2 из 7');
    typeInto(/^Имя/, 'Иван');
    typeInto(/^Email/, 'ivanov@htq.test');
    await clickNext();
    expect(progressText()).toBe('Шаг 2 из 7');
    expect(screen.getByText('Укажите фамилию')).toBeInTheDocument();

    typeInto(/^Фамилия/, 'Иванов');
    await clickNext();
    expect(progressText()).toBe('Шаг 3 из 7');
    expect(screen.queryByText('Укажите фамилию')).toBeNull();
  });

  it('правка фамилии в мастере: через 999 мс PUT нет, через 1000 мс — один PUT с новой фамилией', async () => {
    vi.useFakeTimers();
    renderWizard();
    await tick();
    await clickNext();
    expect(mockSave).not.toHaveBeenCalled();
    typeInto(/^Фамилия/, 'Иванов');
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(mockSave).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(mockSave).toHaveBeenCalledTimes(1);
    const body = mockSave.mock.calls[0]![0];
    expect(body.data.form.last_name).toBe('Иванов');
    expect(body.step).toBe(2);
  });

  it('«Назад» без проверки', async () => {
    renderWizard();
    await clickNext();
    fillContacts();
    await clickNext();
    expect(progressText()).toBe('Шаг 3 из 7');
    // На шаге 3 пусто — «Назад» всё равно ведёт на шаг 2.
    await clickBack();
    expect(progressText()).toBe('Шаг 2 из 7');
    expect(screen.queryByText('Выберите отдел')).toBeNull();
  });

  it('кнопки шагов до дальнего', async () => {
    renderWizard();
    await clickNext();
    fillContacts();
    await clickNext();
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();
    expect(progressText()).toBe('Шаг 4 из 7');
    expect(stepButton(/Финансы/)).toBeDisabled();
    expect(stepButton(/Приём/)).toHaveAttribute('aria-current', 'step');

    fireEvent.click(stepButton(/ФИО и контакты/));
    expect(progressText()).toBe('Шаг 2 из 7');
    expect(stepButton(/Приём/)).toBeEnabled();
    expect(stepButton(/Финансы/)).toBeDisabled();
  });

  it('«Создать» открывает первый шаг с ошибкой', async () => {
    renderWizard();
    await walkToReview();
    // Вернуться на шаг 3 и сбросить отдел.
    fireEvent.click(stepButton(/Отдел и должность/));
    await pickFromCombobox(0, 'Без отдела');
    fireEvent.click(stepButton(/Проверка/));
    expect(progressText()).toBe('Шаг 7 из 7');

    await clickCreateWhenEnabled();
    expect(progressText()).toBe('Шаг 3 из 7');
    expect(screen.getByText('Выберите отдел', { selector: '.text-destructive' })).toBeInTheDocument();
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('Мастер — тело создания', () => {
  it('тело создания — toMatchObject, обрезанные ФИО, без termination_date, discard_draft при черновике', async () => {
    renderWizard();
    // Учётка с отчеством: отчество уезжает в форму, затем его стирают.
    await pickFromCombobox(0, /Иванов Иван/);
    await clickNext();
    typeInto(/^Фамилия/, ' Иванов ');
    typeInto(/^Имя/, ' Иван ');
    typeInto(/^Отчество/, '');
    await clickNext();
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();
    fillHireDate('2024-05-01');
    typeInto(/^Табельный номер/, ' T-5 ');
    for (let i = 0; i < 3; i += 1) await clickNext();
    await clickCreateWhenEnabled();

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const payload = mockCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      first_name: 'Иван', last_name: 'Иванов', email: 'ivanov@htq.test', department_id: 1, position_id: 2,
      hire_date: '2024-05-01', status: 'active', personnel_number: 'T-5', user_id: 7, discard_draft: true,
    });
    expect(payload.middle_name).toBeUndefined();
    expect(payload.termination_date).toBeUndefined();
    expect(payload.date_dismissed).toBeUndefined();
    expect(payload.card_t2).toBeUndefined();
  });
});

describe('Мастер — черновик', () => {
  it('пустой мастер ничего не пишет', async () => {
    const view = renderWizard();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(view.onOpenChange).toHaveBeenCalledWith(false);
    view.unmount();

    const again = renderWizard();
    await clickNext();
    await clickBack();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(again.onOpenChange).toHaveBeenCalledWith(false);
    again.onOpenChange.mockClear();
    // «Отмена» в том же положении закрывает без вопроса.
    await clickButton(/^Отмена$/);
    expect(screen.queryByText('Удалить черновик?')).toBeNull();
    expect(again.onOpenChange).toHaveBeenCalledWith(false);
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('тело черновика: канонический step, только editableSections, null вместо пустых, без пароля', async () => {
    // Без права на оклад: «Личные данные Т-2» — видимый шаг 5, канонический 6.
    can.mockImplementation(deny('hr.employees.salary:view'));
    renderWizard();
    await walkToReview();
    fireEvent.click(stepButton(/Личные данные Т-2/));
    expect(progressText()).toBe('Шаг 5 из 6');
    mockSave.mockClear();
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/ИИН/), { target: { value: '900101300123' } });
    });
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const body = mockSave.mock.calls[0]![0];
    expect(body.step).toBe(6);
    expect(Object.keys(body.data.card_t2 ?? {})).toEqual(['personal']);
    expect(body.data.card_t2!.personal!.inn).toBe('900101300123');
    expect(body.data.card_t2!.personal!.birth_place).toBeNull();
    expect(body.data.form.phone).toBeNull();
    expect(Object.keys(body.data.form).sort()).toEqual([
      'avatar_url', 'date_hired', 'department', 'email', 'first_name', 'last_name', 'middle_name',
      'notes', 'personnel_number', 'phone', 'position', 'status', 'user',
    ]);
    expect(JSON.stringify(body)).not.toMatch(/password/i);
  });

  it('«Далее» пишет сразу — после правки и у заведённого черновика без правок', async () => {
    const first = renderWizard();
    await clickNext();
    fillContacts();
    await clickNext();
    // Без ожидания 1 с: PUT ушёл на «Далее» с новым шагом.
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0]![0].step).toBe(3);
    first.unmount();

    mockSave.mockClear();
    const draft = savedDraft();
    renderWizard({ draft: { kind: 'ready', initial: draft } });
    expect(progressText()).toBe('Шаг 3 из 7');
    await waitFor(() => expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('ИТ'));
    await clickNext();
    expect(mockSave).toHaveBeenCalledTimes(1);
    const body = mockSave.mock.calls[0]![0];
    expect(body.step).toBe(4);
    expect(body.data.form).toMatchObject(draft.data.form);
  });

  it('«Свернуть», крестик, Esc — сохранить, не удалять', async () => {
    for (const close of ['collapse', 'cross', 'esc'] as const) {
      mockSave.mockClear();
      const view = renderWizard();
      await clickNext();
      typeInto(/^Фамилия/, 'Иванов');
      if (close === 'collapse') fireEvent.click(screen.getByRole('button', { name: 'Свернуть' }));
      if (close === 'cross') fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      if (close === 'esc') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(mockSave, close).toHaveBeenCalledTimes(1);
      expect(mockSave.mock.calls[0]![0].data.form.last_name).toBe('Иванов');
      expect(view.onOpenChange).toHaveBeenCalledWith(false);
      expect(mockSave.mock.invocationCallOrder[0]!).toBeLessThan(view.onOpenChange.mock.invocationCallOrder[0]!);
      view.unmount();
    }
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('«Отмена» → «Удалить» / «Оставить»', async () => {
    const view = renderWizard();
    await clickNext();
    typeInto(/^Фамилия/, 'Иванов');
    await clickButton(/^Отмена$/);
    expect(screen.getByText('Удалить черновик?')).toBeInTheDocument();
    expect(view.onOpenChange).not.toHaveBeenCalled();
    await clickButton(/^Удалить$/);
    await waitFor(() => expect(view.onOpenChange).toHaveBeenCalledWith(false));
    expect(mockDelete).toHaveBeenCalledTimes(1);
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
    expect(mockSave).not.toHaveBeenCalled();
    view.unmount();

    const kept = renderWizard({ draft: { kind: 'ready', initial: savedDraft({ step: 2 }) } });
    await clickButton(/^Отмена$/);
    expect(screen.getByText('Удалить черновик?')).toBeInTheDocument();
    typeInto(/^Фамилия/, 'Петров');
    await clickButton(/^Оставить$/);
    expect(kept.onOpenChange).toHaveBeenCalledWith(false);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0]![0].data.form.last_name).toBe('Петров');
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('ошибка сохранения — тост, форма работает', async () => {
    mockSave.mockRejectedValue({ response: { status: 500, data: {} } });
    renderWizard();
    await clickNext();
    fillContacts();
    await clickNext();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Черновик не сохранён'));
    expect(progressText()).toBe('Шаг 3 из 7');
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();
    expect(progressText()).toBe('Шаг 4 из 7');
    await clickBack();
    await clickBack();
    expect(screen.getByDisplayValue('Иванов')).toBeInTheDocument();
  });

  it('prefill без draft — ни одного запроса черновика, тело без discard_draft', async () => {
    const view = renderWizard({
      draft: undefined,
      prefill: { last_name: 'Серикбаев', first_name: 'Нурлан', email: 'nurlan@example.kz', department_id: 1, position_id: 2, hire_date: '2030-04-01' },
    });
    expect(screen.queryByRole('button', { name: 'Свернуть' })).toBeNull();
    await clickNext();
    typeInto(/^Отчество/, 'Ержанович');
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
    await walkToReviewFromContacts();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect((mockCreate.mock.calls[0]![0] as Record<string, unknown>).discard_draft).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(view.onOpenChange).toHaveBeenCalledWith(false);
    expect(fetchEmployeeDraft).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

/** С шага 2 с заполненными ФИО — до «Проверки». */
async function walkToReviewFromContacts() {
  for (let i = 0; i < 6 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) await clickNext();
}

describe('Мастер — заморозка и создание', () => {
  it('смена шага гасит таймер, POST после неё, после POST — ни одного PUT', async () => {
    vi.useFakeTimers();
    renderWizard();
    await tick();
    await walkToReview();
    fireEvent.click(stepButton(/Личные данные Т-2/));
    await tick();
    mockSave.mockClear();
    typeInto(/ИИН/, '900101300123');
    await act(() => vi.advanceTimersByTimeAsync(300));
    await clickNext();
    expect(mockSave).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(mockSave).toHaveBeenCalledTimes(1);

    await clickCreateWhenEnabled();
    await tick();
    expect(mockCreate).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it('PUT в полёте — POST после него', async () => {
    const pending = deferred<{ draft: null }>();
    mockSave.mockImplementation(() => pending.promise);
    renderWizard();
    await walkToReview();
    expect(mockSave).toHaveBeenCalled();
    await clickCreateWhenEnabled();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(mockCreate).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ draft: null }); });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const lastSave = Math.max(...mockSave.mock.invocationCallOrder);
    expect(lastSave).toBeLessThan(mockCreate.mock.invocationCallOrder[0]!);
  });

  it('закрытие после успеха без сохранения', async () => {
    const view = renderWizard();
    await walkToReview();
    const before = mockSave.mock.calls.length;
    await clickCreateWhenEnabled();
    await waitFor(() => expect(view.onOpenChange).toHaveBeenCalledWith(false));
    await act(async () => { await new Promise((r) => setTimeout(r, 2000)); });
    expect(mockSave.mock.calls.length).toBe(before);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('ошибка создания возобновляет автосохранение', async () => {
    mockCreate.mockRejectedValueOnce({ response: { status: 409, data: { detail: 'Почта уже занята' } } });
    const view = renderWizard();
    await walkToReview();
    await clickCreateWhenEnabled();
    expect(await screen.findByText('Почта уже занята')).toBeInTheDocument();
    expect(view.onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(stepButton(/ФИО и контакты/));
    const before = mockSave.mock.calls.length;
    typeInto(/^Email/, 'other@htq.test');
    await waitFor(() => expect(mockSave.mock.calls.length).toBe(before + 1), { timeout: 3000 });
    expect(mockSave.mock.calls.at(-1)![0].data.form.email).toBe('other@htq.test');
  });
});

describe('Мастер — утечки', () => {
  it('ни хранилищ, ни значений полей в console.*; warn — статус и code', async () => {
    const secrets = ['Секретов', 'Тайный', 'secret@htq.test', '7011234567', 'TN-777', '987654', '900101300123'];
    const local = vi.spyOn(Storage.prototype, 'setItem');
    const spies = (['debug', 'log', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m));
    mockCreate.mockRejectedValueOnce({
      response: { status: 422, data: { detail: "Invalid decimal for salary: '987654'" } },
    });

    renderWizard();
    await clickNext();
    fillContacts({ last: 'Секретов', first: 'Тайный', email: 'secret@htq.test' });
    await waitFor(() => expect(mockSave).toHaveBeenCalled(), { timeout: 3000 });
    await clickNext();
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();
    fillHireDate();
    typeInto(/^Табельный номер/, 'TN-777');
    await clickNext();
    typeInto(/Оклад|Зарплата/, '987654');
    await clickNext();
    typeInto(/ИИН/, '900101300123');
    await clickNext();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByText(/Введите число/).length).toBeGreaterThan(0));

    expect(local).not.toHaveBeenCalled();
    for (const spy of spies) {
      for (const args of spy.mock.calls) {
        for (const arg of args) {
          let text = String(arg);
          try { text += JSON.stringify(arg); } catch { /* циклические объекты */ }
          for (const secret of secrets) expect(text).not.toContain(secret);
        }
      }
    }
    const warn = spies[3]!;
    expect(warn).toHaveBeenCalledWith('[hr.employees] save error', 422, undefined);
  });
});

describe('Мастер — права и сессия', () => {
  it('без права создания — текст отказа, ни шагов, ни полей, ни запросов; при загрузке прав — «Загрузка…»', async () => {
    can.mockImplementation(deny('hr.employees:create'));
    const view = renderWizard();
    expect(screen.getByText(/Создавать карточки сотрудников может/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Закрыть' })).toBeInTheDocument();
    expect(screen.queryByText(/Шаг \d+ из \d+/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Далее' })).toBeNull();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(fetchDepartments).not.toHaveBeenCalled();
    expect(fetchPositions).not.toHaveBeenCalled();
    expect(fetchEmployeeUsers).not.toHaveBeenCalled();
    view.unmount();

    perms.isLoading = true;
    renderWizard();
    expect(screen.getByText('Загрузка…')).toBeInTheDocument();
    expect(screen.queryByText(/Создавать карточки сотрудников может/)).toBeNull();
  });

  it('новый проп draft у открытого мастера ничего не меняет; повторное открытие берёт новый', async () => {
    const view = renderWizard({ draft: { kind: 'ready', initial: savedDraft({ step: 2 }) } });
    expect(progressText()).toBe('Шаг 2 из 7');
    expect(screen.getByDisplayValue('Иванов')).toBeInTheDocument();

    const other = savedDraft({ step: 4 });
    other.data.form.last_name = 'Сидоров';
    view.rerenderWith({ draft: { kind: 'ready', initial: other } });
    view.rerenderWith({ draft: { kind: 'unavailable' } });
    expect(progressText()).toBe('Шаг 2 из 7');
    expect(screen.getByDisplayValue('Иванов')).toBeInTheDocument();
    expect(screen.queryByText(/Черновик сейчас недоступен/)).toBeNull();

    // Режим записи взят при открытии — правка сохраняется.
    typeInto(/^Фамилия/, 'Петров');
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(mockSave.mock.calls[0]![0].data.form.last_name).toBe('Петров');

    view.rerenderWith({ open: false, draft: { kind: 'ready', initial: other } });
    view.rerenderWith({ open: true, draft: { kind: 'ready', initial: other } });
    expect(progressText()).toBe('Шаг 4 из 7');
    await clickBack();
    await clickBack();
    expect(screen.getByDisplayValue('Сидоров')).toBeInTheDocument();
  });
});
