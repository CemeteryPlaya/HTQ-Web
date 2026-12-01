/**
 * Форма сотрудника со встроенными секциями Т-2.
 *
 * Главное, что проверяем: секции гейтуются посекционным RBAC, а в payload
 * уходят ТОЛЬКО изменённые секции — иначе «открыл и сохранил» затирало бы
 * чужие данные.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { EmployeeFormDialog } from '@/components/hr/EmployeeFormDialog';
import {
  clickCreateWhenEnabled, clickBack, clickNext, fillHireDate, pickFromCombobox,
} from '@/components/hr/employeeWizard/__tests__/helpers';

// Права — `usePermissions().can(node, flag)` (задача 10 блока I). Секции
// Т-2 сидят на узлах `hr.employees.salary` (финансы) и
// `hr.employees.passport` (личные данные) — `SECTION_NODE` в cardT2Fields.
// Мок по умолчанию разрешает всё; кейсы ниже отзывают ОДИН признак на одном
// узле — ровно то, что раньше выражалось через `hasPerm('hr.card.<секция>.
// <view|edit>')`.
const can = vi.fn<(node: string, flag: string) => boolean>();
const deny = (node: string, flag: string) => (n: string, f: string) => !(n === node && f === flag);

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
  fetchCardT2: vi.fn(async () => ({
    financial: { salary: '450000.00', bonus: null, bank_account: null },
    personal: { passport_data: null, inn: null, birth_date: null, birth_place: null, citizenship: 'KZ' },
  })),
  createEmployeeWithCard: vi.fn(async () => ({ id: 99 })),
  updateEmployeeWithCard: vi.fn(async () => ({ id: 42 })),
  createDepartment: vi.fn(),
  createPosition: vi.fn(),
  createEmployeeUser: vi.fn(),
  fetchUserPrefill: vi.fn(async () => ({
    id: 7, full_name: 'Иванов Иван', email: 'ivanov@htq.test',
    first_name: 'Иван', last_name: 'Иванов', patronymic: 'Петрович',
    phone: '+7 705 111-22-33', bio: 'Инженер ПТО', avatar_url: '',
  })),
  // Черновик мастера создания (волна 3) и поиск приказа о приёме.
  fetchEmployeeDraft: vi.fn(async () => ({ draft: null })),
  saveEmployeeDraft: vi.fn(async () => ({ draft: null })),
  deleteEmployeeDraft: vi.fn(async () => undefined),
  fetchHireCandidates: vi.fn(async () => []),
}));

vi.mock('@/components/hr/ShareEmployeeDialog', () => ({
  ShareEmployeeDialog: () => null,
}));

import { createEmployeeWithCard, updateEmployeeWithCard } from '@/api/hr';

const mockCreate = vi.mocked(createEmployeeWithCard);
const mockUpdate = vi.mocked(updateEmployeeWithCard);

const EMPLOYEE = {
  id: 42,
  user_id: 7,
  first_name: 'Иван',
  last_name: 'Иванов',
  email: 'ivanov@htq.test',
  position_id: 2,
  department_id: 1,
  phone: '+77010000000',
  hire_date: '2024-01-09',
  status: 'active',
};

function renderDialog(employee: typeof EMPLOYEE | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <EmployeeFormDialog open employee={employee as never} onOpenChange={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const save = () => act(() => {
  fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/ }));
});

beforeEach(() => {
  vi.clearAllMocks();
  can.mockImplementation(() => true);
});

describe('EmployeeFormDialog — секции Т-2', () => {
  it('не показывает секцию без права view', async () => {
    can.mockImplementation(
      (node, flag) => !(node === 'hr.employees.salary' && (flag === 'view' || flag === 'edit')),
    );
    renderDialog(EMPLOYEE);

    await waitFor(() => expect(screen.getByText(/Личные данные/)).toBeInTheDocument());
    expect(screen.queryByText(/Финансовые данные/)).not.toBeInTheDocument();
  });

  it('скрывает секцию, на которую есть edit, но нет view — иначе сохранение затёрло бы её null-ами', async () => {
    // edit есть, view нет: показывать нечего, а показать пустую форму значит
    // предложить пользователю затереть данные, которых он не видит.
    can.mockImplementation(deny('hr.employees.salary', 'view'));
    renderDialog(EMPLOYEE);

    await waitFor(() => expect(screen.getByText(/Личные данные/)).toBeInTheDocument());
    expect(screen.queryByText(/Финансовые данные/)).not.toBeInTheDocument();
  });

  it('делает поля read-only при view без edit', async () => {
    can.mockImplementation(deny('hr.employees.salary', 'edit'));
    renderDialog(EMPLOYEE);

    fireEvent.click(await screen.findByText(/Финансовые данные/));
    expect(await screen.findByLabelText(/Оклад|Зарплата/)).toHaveAttribute('readonly');
  });

  it('шлёт только изменённые секции', async () => {
    renderDialog(EMPLOYEE);

    // Раскрываем «Финансовые данные» и ждём, пока в поле реально появится
    // значение с сервера (450000.00 из мока fetchCardT2) — иначе тест не
    // отличит корректно засеянный t2Initial от несеянного вообще: обе секции
    // «чистые» (financial) или «грязные» (personal) одинаково независимо от
    // того, дождались ли мы GET. Этот waitFor — как раз то ожидание.
    fireEvent.click(await screen.findByText(/Финансовые данные/));
    await screen.findByDisplayValue('450000.00');

    fireEvent.click(await screen.findByText(/Личные данные/));
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/Гражданство/), { target: { value: 'RU' } });
    });
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, payload] = mockUpdate.mock.calls[0]!;
    expect(Object.keys(payload.card_t2 as object)).toEqual(['personal']);
    expect((payload.card_t2 as Record<string, Record<string, unknown>>).personal!.citizenship).toBe('RU');
  });

  it('не кладёт card_t2 в тело, если Т-2 не трогали', async () => {
    renderDialog(EMPLOYEE);

    // Тот же якорь, что и выше: без него тест не заметил бы регрессию, где
    // секция редактируема ДО того, как загрузились её текущие значения.
    fireEvent.click(await screen.findByText(/Финансовые данные/));
    await screen.findByDisplayValue('450000.00');
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]![1]).not.toHaveProperty('card_t2');
  });

  it('не отправляет запрос при нечисловом окладе', async () => {
    renderDialog(EMPLOYEE);

    fireEvent.click(await screen.findByText(/Финансовые данные/));
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/Оклад|Зарплата/), { target: { value: 'много' } });
    });
    save();

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByText(/Введите число/)).toBeInTheDocument();
  });

  it('секция без view никогда не уходит в payload, даже когда другая секция изменена', async () => {
    // Вторая половина инварианта editableSections ⊆ visibleSections: тест
    // «шлёт только изменённые секции» проверяет, что чистая секция не уходит,
    // но editableSections = T2_SECTIONS.filter(edit) (без фильтра по view)
    // прошёл бы его тоже — скрытая секция там не трогается и потому «чистая».
    // Явно проверяем, что financial без view не попадает в payload, даже
    // когда мы редактируем другую (personal) секцию.
    can.mockImplementation(deny('hr.employees.salary', 'view'));
    renderDialog(EMPLOYEE);

    // financial здесь скрыта (нет view), так что якорить на её значении
    // нельзя — вместо этого ждём загруженное значение самой видимой секции
    // (citizenship: 'KZ' из мока fetchCardT2), прежде чем её трогать. Без
    // этого якоря editableSections = [] (данные ещё не пришли) сделал бы
    // personal.citizenship «недирти» по той же причине, по которой это
    // ловят два теста выше, — тест проходил бы, не проверяя ничего.
    fireEvent.click(await screen.findByText(/Личные данные/));
    await screen.findByDisplayValue('KZ');
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/Гражданство/), { target: { value: 'RU' } });
    });
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, payload] = mockUpdate.mock.calls[0]!;
    expect(payload.card_t2 as object).not.toHaveProperty('financial');
    expect(Object.keys(payload.card_t2 as object)).toEqual(['personal']);
  });

  it('в режиме создания нет кнопок «Открыть карточку» и «Поделиться»', () => {
    renderDialog(null);

    expect(screen.queryByRole('button', { name: /Открыть карточку/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Поделиться/ })).not.toBeInTheDocument();
  });

  it('в режиме редактирования обе кнопки есть', async () => {
    renderDialog(EMPLOYEE);

    expect(await screen.findByRole('button', { name: /Открыть карточку/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Поделиться/ })).toBeInTheDocument();
  });

  it('создание уходит одним POST с вложенным card_t2', async () => {
    // Это и есть headline user story фичи — завести сотрудника вместе с Т-2
    // за один заход. Без этого теста регрессия, уронившая card_t2 из ветки
    // создания, осталась бы зелёной на фронте (её ловит только бэкенд).
    // Волна 3: создание — мастер, шаги 1→7.
    renderDialog(null);

    // Шаг 1 — учётная запись: её данные уезжают в поля карточки.
    await waitFor(() => expect(screen.getAllByRole('combobox')).toHaveLength(1));
    fireEvent.click(screen.getByRole('combobox'));
    await act(async () => {
      fireEvent.click(await screen.findByText(/Иванов Иван/));
    });
    await clickNext();

    // Шаг 2 — ФИО и почта уже из учётки.
    expect(screen.getByDisplayValue('Иванов')).toBeInTheDocument();
    await clickNext();

    // Шаг 3 — отдел и должность.
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();

    // Шаг 4 — дата приёма. Dialog рендерится в портал document.body.
    fillHireDate('2024-05-01');
    await clickNext();

    // Шаг 5 — «Финансы».
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/Оклад|Зарплата/), { target: { value: '600000' } });
    });
    await clickNext();
    // Шаг 6 — «Личные данные Т-2» без правок, затем «Проверка».
    await clickNext();

    await clickCreateWhenEnabled();

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const [payload] = mockCreate.mock.calls[0]!;
    expect(payload).toMatchObject({
      user_id: 7,
      department_id: 1,
      position_id: 2,
      hire_date: '2024-05-01',
    });
    expect(payload.card_t2).toEqual({
      financial: { salary: '600000', bonus: null, bank_account: null },
    });
  });

  it('403 "Missing permission: hr.card.<section>.edit" разворачивает секцию и подсвечивает ошибку в её заголовке', async () => {
    // Раньше 403 раскрывал секцию, но никогда не populate-ил t2Errors — бейдж
    // в заголовке (sectionHasError) не рисовался, и пользователь видел только
    // сырую английскую строку в общем баннере, не понимая, какая секция
    // виновата.
    mockUpdate.mockRejectedValueOnce({
      response: { status: 403, data: { detail: 'Missing permission: hr.card.financial.edit' } },
    });
    renderDialog(EMPLOYEE);

    // Ждём, пока GET /card/t2 долетит и авторитетный посев (round 1/3
    // эффекта) уже случится, ПРЕЖДЕ чем сохранять — иначе тест ловил бы не
    // «403 не подсвечивает ошибку», а отдельную (не входящую в этот finding)
    // гонку между поздним GET и уже показанной ошибкой: посев сбрасывает
    // t2Errors/openSections на первый показ данных, и он может случиться уже
    // ПОСЛЕ того, как onError их выставил, если кликнуть «Сохранить» раньше,
    // чем прогрузится карточка.
    await waitFor(() => expect(screen.queryByText('Загрузка…')).not.toBeInTheDocument());
    // Секция «Финансовые данные» пока свёрнута — «Оклад» ещё не в DOM.
    expect(screen.queryByLabelText(/Оклад|Зарплата/)).not.toBeInTheDocument();

    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    // Секция раскрылась — поле «Оклад» из CollapsibleContent теперь в DOM
    // (Radix Collapsible размонтирует закрытое содержимое).
    expect(await screen.findByLabelText(/Оклад|Зарплата/)).toBeInTheDocument();
    // И заголовок секции подсвечен бейджем ошибки.
    expect(await screen.findByText('Проверьте поля')).toBeInTheDocument();
  });
});

describe('EmployeeFormDialog — статус «уволен» и право перевода', () => {
  // Фикс-раунд 1 задачи 10 блока I. Бэкенд (apps/hr/views.py::
  // _update_employee) требует EMPLOYEES_TRANSFER для terminated/suspended/
  // rejected — раньше селект целиком открывался по `canWriteBasic`, и middle
  // выбирал «уволен», чтобы получить 403. Недоступные поля в этом диалоге
  // помечаются `disabled` (отдел, должность) — тот же приём и здесь.
  //
  // Radix Select в jsdom открывается pointerDown'ом по триггеру (полифиллы
  // Pointer Capture — в src/test/setup.ts; приём — как в
  // components/__tests__/BodyPointerEventsGuard.test.tsx).
  const openStatusSelect = async () => {
    const trigger = (await screen.findByText(/Активен/)).closest('button');
    expect(trigger).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    });
    return screen.findByRole('option', { name: /Уволен/ });
  };

  it('без права перевода пункт «Уволен» недоступен, остальные статусы — доступны', async () => {
    can.mockImplementation(deny('hr.employees.transfer', 'edit'));
    renderDialog(EMPLOYEE);

    const terminated = await openStatusSelect();
    expect(terminated).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('option', { name: /Неактивен/ })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('с правом перевода пункт «Уволен» доступен', async () => {
    renderDialog(EMPLOYEE);

    const terminated = await openStatusSelect();
    expect(terminated).not.toHaveAttribute('aria-disabled', 'true');
  });
});

describe('EmployeeFormDialog — PATCH только изменённых полей перевода (T10-A)', () => {
  // Бэкенд требует права перевода при ЛЮБОМ присланном department_id/
  // position_id/termination_date и статусе «уволен»; форма раньше слала отдел
  // и должность всегда — middle получал 403 за то, чего не менял.
  it('нетронутые отдел, должность и статус в PATCH не уходят', async () => {
    can.mockImplementation(deny('hr.employees.transfer', 'edit'));
    renderDialog(EMPLOYEE);

    fireEvent.click(await screen.findByText(/Финансовые данные/));
    await screen.findByDisplayValue('450000.00');
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, payload] = mockUpdate.mock.calls[0]!;
    expect(payload).not.toHaveProperty('department_id');
    expect(payload).not.toHaveProperty('position_id');
    expect(payload).not.toHaveProperty('status');
    expect(payload).not.toHaveProperty('termination_date');
    expect(payload).toMatchObject({ phone: EMPLOYEE.phone, first_name: EMPLOYEE.first_name });
  });

  it('изменённый статус уходит', async () => {
    renderDialog(EMPLOYEE);
    fireEvent.click(await screen.findByText(/Финансовые данные/));
    await screen.findByDisplayValue('450000.00');

    const trigger = (await screen.findByText(/Активен/)).closest('button');
    act(() => {
      fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    });
    fireEvent.click(await screen.findByRole('option', { name: /Неактивен/ }));
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, payload] = mockUpdate.mock.calls[0]!;
    expect(payload).toHaveProperty('status');
    expect(payload).not.toHaveProperty('department_id');
  });
});

describe('EmployeeFormDialog — статус при создании (T10-B)', () => {
  const statusTrigger = async () => (await screen.findByText(/Активен/)).closest('button');

  // Тест «без права создания селект статуса недоступен» заменён осознанно
  // (волна 3, спека §2.5 AC-9): в мастере без права создания полей нет вовсе —
  // см. `EmployeeWizard.test.tsx` (AC-30).

  it('с правом создания селект открыт, и «Уволен» в ветке создания не закрыт', async () => {
    renderDialog(null);
    // Шаги 1–3 мастера, статус — на шаге 4 «Приём».
    await clickNext();
    fireEvent.change(screen.getByLabelText(/^Фамилия/), { target: { value: 'Иванов' } });
    fireEvent.change(screen.getByLabelText(/^Имя/), { target: { value: 'Иван' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'ivanov@htq.test' } });
    await clickNext();
    await pickFromCombobox(0, 'ИТ');
    await pickFromCombobox(1, 'Инженер');
    await clickNext();

    const trigger = await statusTrigger();
    expect(trigger).not.toBeDisabled();
    act(() => {
      fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    });
    expect(await screen.findByRole('option', { name: /Уволен/ })).not.toHaveAttribute('aria-disabled', 'true');
  });
});

describe('EmployeeFormDialog — досев из аккаунта', () => {
  /** Открыть комбобокс пользователей (шаг 1 мастера) и выбрать первого. */
  const pickUser = async () => {
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    const option = await screen.findByText(/Иванов Иван/);
    await act(async () => {
      fireEvent.click(option);
    });
  };

  it('подставляет телефон и био выбранного аккаунта', async () => {
    renderDialog(null);
    await pickUser();
    // Поля учётки видны на шаге 2.
    await clickNext();

    await waitFor(() => {
      expect(screen.getAllByText(/Подставлено из аккаунта/).length).toBeGreaterThan(0);
    });
    expect(screen.getByDisplayValue('Инженер ПТО')).toBeInTheDocument();
  });

  it('не затирает то, что HR ввёл руками', async () => {
    // Смена выбранного пользователя не должна молча съедать набранный текст —
    // иначе HR потеряет правку, даже не заметив этого.
    renderDialog(null);
    await clickNext();
    fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: 'Своя заметка' } });
    await clickBack();

    await pickUser();
    await clickNext();

    await waitFor(() => {
      expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Своя заметка');
    });
  });
});

describe('EmployeeFormDialog — карточка по данным кандидата (рекрутинг)', () => {
  it('заполняет форму из prefill и отдаёт заведённую карточку в onCreated', async () => {
    const onCreated = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <EmployeeFormDialog open employee={null} onOpenChange={vi.fn()} onCreated={onCreated}
            prefill={{ last_name: 'Серикбаев', first_name: 'Нурлан', middle_name: 'Ержанович',
              email: 'nurlan@example.kz', phone: '+7 701 555 11 22', department_id: 1,
              position_id: 2, hire_date: '2030-04-01' }} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    // Мастер открывается на шаге 1 с заполненными полями (волна 3).
    await clickNext();
    expect(await screen.findByDisplayValue('Серикбаев')).toBeInTheDocument();
    expect(screen.getByDisplayValue('nurlan@example.kz')).toBeInTheDocument();
    for (let i = 0; i < 5 && !screen.queryByRole('button', { name: /^Создать$/ }); i += 1) await clickNext();
    await clickCreateWhenEnabled();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      last_name: 'Серикбаев', first_name: 'Нурлан', middle_name: 'Ержанович',
      department_id: 1, position_id: 2, hire_date: '2030-04-01',
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 99 }));
    // Без пропа `draft` черновик не ведётся: флага удаления в теле нет.
    expect(mockCreate.mock.calls[0][0].discard_draft).toBeUndefined();
  });
});

describe('EmployeeFormDialog — правка без мастера (волна 3)', () => {
  it('в режиме правки нет «Шаг N из M» и «Далее»', async () => {
    renderDialog(EMPLOYEE);

    expect(await screen.findByRole('button', { name: /^Сохранить$/ })).toBeInTheDocument();
    expect(screen.queryByText(/Шаг \d+ из \d+/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Далее/ })).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});
