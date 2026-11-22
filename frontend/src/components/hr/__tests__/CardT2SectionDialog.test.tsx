/**
 * Тесты на правку Т-2 карточки — того самого блока «Финансы»/«Личные данные»,
 * который до этого нельзя было заполнить: во фронтенде не было ни одного
 * вызова на запись, только GET.
 *
 * Главное, что проверяем: сотруднику, заведённому БЕЗ карточки (бэкенд отдаёт
 * секцию со всеми null), форма открывается и сохраняется — строку `EmployeeCard`
 * создаёт `upsert` на бэкенде при первом же сохранении.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { CardT2SectionDialog } from '@/components/hr/CardT2SectionDialog';

vi.mock('@/api/hr', () => ({ updateCardT2: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { updateCardT2 } from '@/api/hr';

const mockUpdate = vi.mocked(updateCardT2);

// Подпись оклада в русской локали — «Зарплата», запасной текст — «Оклад»:
// тесты загружают настоящие переводы (src/test/setup.ts), поэтому ищем по обоим.
const SALARY = /Оклад|Зарплата/;

function renderDialog(
  section: 'financial' | 'personal',
  values: Record<string, string | null> | undefined,
  onClose = vi.fn(),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CardT2SectionDialog
        employeeId={42}
        section={section}
        values={values}
        open
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onClose };
}

const save = () => act(() => {
  fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
});
const typeInto = (labelRe: RegExp, value: string) => act(() => {
  fireEvent.change(screen.getByLabelText(labelRe), { target: { value } });
});

beforeEach(() => {
  mockUpdate.mockReset();
  mockUpdate.mockResolvedValue({});
});

describe('CardT2SectionDialog', () => {
  it('заполняет «Финансы» у сотрудника БЕЗ карточки (все значения null)', async () => {
    renderDialog('financial', { salary: null, bonus: null, bank_account: null });

    typeInto(SALARY, '450000');
    typeInto(/Банковский счёт/, 'KZ123');
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith(42, 'financial', {
      salary: '450000',
      bonus: null,        // пустое поле уходит null, а не '' — иначе 422 на бэкенде
      bank_account: 'KZ123',
    });
  });

  it('шлёт ТОЛЬКО свою секцию — правка «Личных данных» не трогает финансы', async () => {
    renderDialog('personal', undefined);

    typeInto(/Гражданство/, 'KZ');
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const [, section, payload] = mockUpdate.mock.calls[0]!;
    expect(section).toBe('personal');
    expect(Object.keys(payload).sort()).toEqual([
      'birth_date', 'birth_place', 'citizenship', 'citizenship_kind', 'gender', 'id_doc_issued_at',
      'id_doc_issued_by', 'id_doc_kind', 'id_doc_number', 'id_doc_valid_to', 'inn',
      'marital_status', 'passport_data', 'registration_address', 'residence_address',
    ]);
  });

  it('выбор из списка уходит кодом бэкенда, а не подписью', async () => {
    renderDialog('personal', undefined);

    act(() => {
      fireEvent.change(screen.getByLabelText(/^Пол$/), { target: { value: 'female' } });
    });
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const payload = mockUpdate.mock.calls[0]![2];
    expect(payload.gender).toBe('female');
    expect(payload.id_doc_kind).toBeNull();
  });

  it('нормализует запятую в сумме к точке', async () => {
    renderDialog('financial', undefined);

    typeInto(SALARY, '450000,50');
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]![2].salary).toBe('450000.50');
  });

  it('не отправляет запрос при нечисловой сумме и показывает ошибку', () => {
    renderDialog('financial', undefined);

    typeInto(SALARY, 'много');
    save();

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByText(/Введите число/)).toBeInTheDocument();
  });

  it('подставляет уже сохранённые значения при открытии', () => {
    renderDialog('personal', {
      id_doc_number: '045678912',
      id_doc_valid_to: '2030-05-01',
      marital_status: 'married',
    });

    expect(screen.getByLabelText(/Номер документа/)).toHaveValue('045678912');
    expect(screen.getByLabelText(/Действителен до/)).toHaveValue('2030-05-01');
    expect(screen.getByLabelText(/Семейное положение/)).toHaveValue('married');
  });

  it('закрывается после успешного сохранения', async () => {
    const { onClose } = renderDialog('financial', undefined);

    typeInto(SALARY, '1000');
    save();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
