/**
 * Форма сотрудника со встроенными секциями Т-2.
 *
 * Главное, что проверяем: секции гейтуются посекционным RBAC, а в payload
 * уходят ТОЛЬКО изменённые секции — иначе «открыл и сохранил» затирало бы
 * чужие данные.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { corporateEmail } from '@/lib/translit';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach, onTestFinished } from 'vitest';

import { EmployeeFormDialog } from '@/components/hr/EmployeeFormDialog';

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
  // Объекты (24.11): закрытый в выбор не попадает.
  fetchWorkSites: vi.fn(async () => ({
    available: true,
    items: [
      { id: 5, name: 'Аккудук', region: 'Кыргызстан', status: 'active' },
      { id: 6, name: 'Старый объект', region: null, status: 'closed' },
    ],
  })),
  createWorkSite: vi.fn(),
  createDepartment: vi.fn(),
  createPosition: vi.fn(),
  createEmployeeUser: vi.fn(),
  fetchUserPrefill: vi.fn(async () => ({
    id: 7, full_name: 'Иванов Иван', email: 'ivanov@htq.test',
    first_name: 'Иван', last_name: 'Иванов', patronymic: 'Петрович',
    phone: '+7 705 111-22-33', bio: 'Инженер ПТО', avatar_url: '',
  })),
}));

vi.mock('@/components/hr/ShareEmployeeDialog', () => ({
  ShareEmployeeDialog: () => null,
}));

import { createEmployeeWithCard, createWorkSite, fetchWorkSites, updateEmployeeWithCard } from '@/api/hr';

const mockCreate = vi.mocked(createEmployeeWithCard);
const mockUpdate = vi.mocked(updateEmployeeWithCard);
const mockCreateSite = vi.mocked(createWorkSite);
const mockFetchSites = vi.mocked(fetchWorkSites);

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
    renderDialog(null);

    // В режиме создания role="combobox" получают 5 элементов: Пользователь,
    // Статус (это тоже Radix Select — он тоже рендерит role="combobox"),
    // Отдел, Должность, Объект — в этом порядке в DOM. Статус и объект здесь
    // не нужны; объект ждём, чтобы список не менялся под ногами.
    await waitFor(() => expect(screen.getAllByRole('combobox')).toHaveLength(5));
    const [userCombo, , departmentCombo, positionCombo] = screen.getAllByRole('combobox');

    fireEvent.click(userCombo!);
    fireEvent.click(await screen.findByText(/Иванов Иван/));

    fireEvent.click(departmentCombo!);
    fireEvent.click(await screen.findByText('ИТ'));

    fireEvent.click(positionCombo!);
    fireEvent.click(await screen.findByText('Инженер'));

    // Dialog рендерится в портал document.body, а не в container render()-а —
    // ищем по всему документу.
    const dateInput = document.querySelector('input[type="date"]');
    expect(dateInput).toBeTruthy();
    fireEvent.change(dateInput!, { target: { value: '2024-05-01' } });

    // Заполняем Т-2 поле — секция открыта по умолчанию правами (can
    // мокнут в true), только раскрываем Collapsible.
    fireEvent.click(await screen.findByText(/Финансовые данные/));
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/Оклад|Зарплата/), { target: { value: '600000' } });
    });

    save();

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

  it('без права создания селект статуса недоступен — как отдел и должность', async () => {
    can.mockImplementation(deny('hr.employees', 'create'));
    renderDialog(null);

    expect(await statusTrigger()).toBeDisabled();
  });

  it('с правом создания селект открыт, и «Уволен» в ветке создания не закрыт', async () => {
    renderDialog(null);

    const trigger = await statusTrigger();
    expect(trigger).not.toBeDisabled();
    act(() => {
      fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    });
    expect(await screen.findByRole('option', { name: /Уволен/ })).not.toHaveAttribute('aria-disabled', 'true');
  });
});

describe('EmployeeFormDialog — досев из аккаунта', () => {
  /** Открыть комбобокс пользователей и выбрать первого. */
  const pickUser = async () => {
    // Комбобоксов в форме несколько (пользователь, отдел, должность) —
    // пикер пользователя идёт первым.
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    const option = await screen.findByText(/Иванов Иван/);
    await act(async () => {
      fireEvent.click(option);
    });
  };

  it('подставляет телефон и био выбранного аккаунта', async () => {
    renderDialog(null);
    await pickUser();

    await waitFor(() => {
      expect(screen.getAllByText(/Подставлено из аккаунта/).length).toBeGreaterThan(0);
    });
    expect(screen.getByDisplayValue('Инженер ПТО')).toBeInTheDocument();
  });

  it('не затирает то, что HR ввёл руками', async () => {
    // Смена выбранного пользователя не должна молча съедать набранный текст —
    // иначе HR потеряет правку, даже не заметив этого.
    renderDialog(null);
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Своя заметка' } });

    await pickUser();

    await waitFor(() => {
      expect(textarea.value).toBe('Своя заметка');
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
    expect(await screen.findByDisplayValue('Серикбаев')).toBeInTheDocument();
    expect(screen.getByDisplayValue('nurlan@example.kz')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      last_name: 'Серикбаев', first_name: 'Нурлан', middle_name: 'Ержанович',
      department_id: 1, position_id: 2, hire_date: '2030-04-01',
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 99 }));
  });
});

describe('EmployeeFormDialog — учётная запись принятого кандидата (вариант А, 26.11)', () => {
  const renderHired = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <EmployeeFormDialog open employee={null} onOpenChange={vi.fn()}
            prefill={{ last_name: 'Серикбаев', first_name: 'Нурлан', middle_name: 'Ержанович',
              email: 'nurlan@example.kz', department_id: 1, position_id: 2,
              hire_date: '2030-04-01', suggest_account: true }} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  };

  it('предлагает завести учётную запись по анкете — ФИО и корпоративная почта уже заполнены', async () => {
    renderHired();
    const button = await screen.findByRole('button', { name: 'Создать учётную запись по анкете' });
    fireEvent.click(button);
    // Окно новой учётки: фамилия из анкеты, почта — корпоративная, не личная кандидата.
    expect(await screen.findByDisplayValue(corporateEmail('Нурлан', 'Серикбаев'))).toBeInTheDocument();
    expect(screen.getAllByDisplayValue('Серикбаев').length).toBeGreaterThanOrEqual(2);
  });

  it('без права заводить учётные записи подсказки нет', async () => {
    can.mockImplementation((node: string) => node !== 'hr.accounts');
    renderHired();
    expect(await screen.findByDisplayValue('Серикбаев')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать учётную запись по анкете' })).not.toBeInTheDocument();
  });
});

describe('EmployeeFormDialog — объект, где работает сотрудник (24.11)', () => {
  // Человек может работать не в центральном офисе, а на объекте проекта, в том
  // числе за границей. Поле — рядом с отделом и должностью, объект можно
  // завести прямо из формы.
  const siteCombo = () => screen.findByRole('combobox', { name: 'Объект' });

  function renderNew() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <EmployeeFormDialog open employee={null} onOpenChange={vi.fn()}
            prefill={{ last_name: 'Садыев', first_name: 'Куаныш', email: 'k.s@htq.test',
              department_id: 1, position_id: 2, hire_date: '2026-11-24' }} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  }

  it('выбранный объект уходит в POST; закрытого в выборе нет', async () => {
    renderNew();
    fireEvent.click(await siteCombo());
    expect(screen.queryByText('Старый объект')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByText('Аккудук'));
    expect(await siteCombo()).toHaveTextContent('Аккудук · Кыргызстан');

    save();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ site_id: 5, department_id: 1 });
  });

  it('объект вакансии приходит из данных кандидата (26.11)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <EmployeeFormDialog open employee={null} onOpenChange={vi.fn()}
            prefill={{ last_name: 'Садыев', first_name: 'Куаныш', email: 'k.s2@htq.test',
              department_id: 1, position_id: 2, hire_date: '2026-11-24', site_id: 5 }} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await siteCombo()).toHaveTextContent('Аккудук · Кыргызстан');
    save();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ site_id: 5 });
  });

  it('новый объект заводится из формы и сразу выбирается', async () => {
    const sazagan = { id: 9, name: 'Сазаган', region: 'Кыргызстан', status: 'active' };
    // Как сервер: после создания справочник отдаёт и новый объект.
    const original = mockFetchSites.getMockImplementation()!;
    mockCreateSite.mockImplementationOnce(async () => {
      mockFetchSites.mockImplementation(async () => {
        const base = await original();
        return { ...base, items: [...base.items, sazagan] };
      });
      return sazagan;
    });
    onTestFinished(() => { mockFetchSites.mockImplementation(original); });
    renderNew();
    fireEvent.click(await siteCombo());
    fireEvent.click(await screen.findByRole('button', { name: 'Создать новый объект' }));

    const dialog = await screen.findByRole('dialog', { name: 'Новый объект' });
    fireEvent.change(within(dialog).getByLabelText('Название'), { target: { value: ' Сазаган ' } });
    fireEvent.change(within(dialog).getByLabelText('Страна, регион'), { target: { value: 'Кыргызстан' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(mockCreateSite).toHaveBeenCalledWith({
      name: 'Сазаган', region: 'Кыргызстан', address: undefined,
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Новый объект' })).not.toBeInTheDocument());
    expect(await siteCombo()).toHaveTextContent('Сазаган · Кыргызстан');
  });

  it('такой объект уже есть — выбирается существующий, второй не заводится', async () => {
    mockCreateSite.mockRejectedValueOnce({
      response: { status: 409, data: {
        detail: 'Объект «Аккудук» уже есть — выберите его в списке', code: 'site_exists',
        site: { id: 5, name: 'Аккудук', region: 'Кыргызстан', status: 'active' },
      } },
    });
    renderNew();
    fireEvent.click(await siteCombo());
    fireEvent.click(await screen.findByRole('button', { name: 'Создать новый объект' }));
    const dialog = await screen.findByRole('dialog', { name: 'Новый объект' });
    fireEvent.change(within(dialog).getByLabelText('Название'), { target: { value: 'аккудук' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Новый объект' })).not.toBeInTheDocument());
    expect(await siteCombo()).toHaveTextContent('Аккудук · Кыргызстан');
  });

  it('правка: нетронутый объект в PATCH не уходит', async () => {
    renderDialog({ ...EMPLOYEE, site_id: 5 } as typeof EMPLOYEE);
    expect(await siteCombo()).toHaveTextContent('Аккудук');
    save();
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]![1]).not.toHaveProperty('site_id');
  });

  it('правка: снятый объект уходит явным null', async () => {
    renderDialog({ ...EMPLOYEE, site_id: 5 } as typeof EMPLOYEE);
    fireEvent.click(await siteCombo());
    fireEvent.click(await screen.findByRole('option', { name: /Не указан/ }));
    save();
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]![1]).toMatchObject({ site_id: null });
  });

  it('без права перевода объект существующего сотрудника не меняется — как отдел', async () => {
    can.mockImplementation(deny('hr.employees.transfer', 'edit'));
    renderDialog({ ...EMPLOYEE, site_id: 5 } as typeof EMPLOYEE);
    expect(await siteCombo()).toBeDisabled();
  });

  it('модуль «Задачи» выключен — поля объекта нет', async () => {
    mockFetchSites.mockResolvedValueOnce({ available: false, items: [] });
    renderDialog(EMPLOYEE);
    await screen.findByText(/Финансовые данные/);
    await waitFor(() => expect(mockFetchSites).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: 'Объект' })).not.toBeInTheDocument();
  });
});

describe('EmployeeFormDialog — перевод и увольнение руками (25.11)', () => {
  it('статус «Уволен» без приказа — подсказка и ссылка на приказ об увольнении', async () => {
    renderDialog(EMPLOYEE);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    const terminated = await (async () => {
      const trigger = (await screen.findByText(/Активен/)).closest('button');
      act(() => {
        fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
      });
      return screen.findByRole('option', { name: /Уволен/ });
    })();
    act(() => { fireEvent.click(terminated); });

    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('Увольнение оформляется приказом');
    const link = within(note).getByRole('link', { name: 'Оформить приказ об увольнении' });
    expect(link.getAttribute('href')).toContain('/hr/orders?');
    expect(link.getAttribute('href')).toContain('kind=dismiss');
    expect(link.getAttribute('href')).toContain('employee_id=42');
  });

  it('без права на приказы — подсказка без ссылки', async () => {
    can.mockImplementation(deny('hr.orders', 'create'));
    renderDialog(EMPLOYEE);
    const trigger = (await screen.findByText(/Активен/)).closest('button');
    act(() => {
      fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    });
    act(() => { fireEvent.click(screen.getByRole('option', { name: /Уволен/ })); });
    const note = await screen.findByRole('note');
    expect(within(note).queryByRole('link')).not.toBeInTheDocument();
  });
});
