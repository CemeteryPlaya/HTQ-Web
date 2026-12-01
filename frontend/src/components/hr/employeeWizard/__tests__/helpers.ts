/**
 * Общие шаги тестов мастера создания сотрудника (волна 3, спека §2.5,
 * «Правило для всех тестов R3.5, которые нажимают «Создать»»).
 *
 * `clickCreateWhenEnabled` дожидается доступной кнопки «Создать» и только
 * потом нажимает её: после R3.6 кнопка недоступна, пока идёт поиск приказа о
 * приёме, и синхронный клик попал бы в выключенную кнопку. Работает и на
 * настоящих, и на фейковых таймерах (ответ react-query приходит через
 * `setTimeout(0)`).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';

const CREATE = /^Создать$/;

async function settleTimers(ms = 0) {
  if (vi.isFakeTimers()) await act(() => vi.advanceTimersByTimeAsync(ms));
  else await act(async () => { await Promise.resolve(); });
}

export async function clickCreateWhenEnabled(): Promise<void> {
  if (vi.isFakeTimers()) {
    await settleTimers(0);
    const btn = screen.getByRole('button', { name: CREATE });
    for (let i = 0; i < 50 && (btn as HTMLButtonElement).disabled; i += 1) await settleTimers(10);
    expect(btn).toBeEnabled();
    await act(async () => { fireEvent.click(btn); });
    return;
  }
  const btn = await screen.findByRole('button', { name: CREATE });
  await waitFor(() => expect(btn).toBeEnabled());
  await act(async () => { fireEvent.click(btn); });
}

export async function clickButton(name: string | RegExp): Promise<void> {
  const btn = screen.getByRole('button', { name });
  await act(async () => { fireEvent.click(btn); });
  await settleTimers(0);
}

export const clickNext = () => clickButton(/^Далее$/);
export const clickBack = () => clickButton(/^Назад$/);

/** Номер шага в прогрессе: «Шаг N из M». */
export function progressText(): string {
  return screen.getByText(/^Шаг \d+ из \d+$/).textContent ?? '';
}

export function typeInto(label: RegExp, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

/**
 * Открыть комбобокс (по порядку на шаге) и выбрать вариант. Считаются только
 * кнопки-триггеры: у поля поиска cmdk внутри открытого (или ещё
 * закрывающегося) списка тоже роль `combobox`, и по номеру попадали бы в него.
 */
export async function pickFromCombobox(index: number, option: string | RegExp): Promise<void> {
  // Предыдущий список должен закрыться целиком: закрываясь, он возвращает
  // фокус своему триггеру, и только что открытый соседний список принял бы
  // это за уход фокуса наружу и закрылся бы.
  await popoversClosed();
  const triggers = screen.getAllByRole('combobox').filter((el) => el.tagName === 'BUTTON');
  await act(async () => { fireEvent.click(triggers[index]!); });
  const item = vi.isFakeTimers()
    ? screen.getByText(option)
    : await screen.findByText(option, undefined, { timeout: 3000 });
  await act(async () => { fireEvent.click(item); });
  await settleTimers(0);
  await popoversClosed();
}

async function popoversClosed(): Promise<void> {
  const open = () => document.querySelector('[data-radix-popper-content-wrapper]');
  if (vi.isFakeTimers()) {
    for (let i = 0; i < 20 && open(); i += 1) await settleTimers(10);
    return;
  }
  await waitFor(() => expect(open()).toBeNull(), { timeout: 3000 });
}

/** Шаг 2: фамилия, имя, почта. */
export function fillContacts({ last = 'Иванов', first = 'Иван', email = 'ivanov@htq.test' } = {}): void {
  typeInto(/^Фамилия/, last);
  typeInto(/^Имя/, first);
  typeInto(/^Email/, email);
}

/** Шаг 4: дата приёма — через скрытое системное поле `DateInput`. */
export function fillHireDate(iso = '2024-05-01'): void {
  const input = document.querySelector('input[type="date"]');
  expect(input).toBeTruthy();
  fireEvent.change(input!, { target: { value: iso } });
}

/**
 * Пройти мастер от шага 1 до «Проверки» с обязательными полями: учётка не
 * выбирается, ФИО и почта — `contacts`, отдел «ИТ», должность «Инженер»,
 * дата приёма. Шаги Т-2, если видны, проходятся без правок.
 */
export async function walkToReview(contacts: Parameters<typeof fillContacts>[0] = {}): Promise<void> {
  await clickNext();
  fillContacts(contacts);
  await clickNext();
  await pickFromCombobox(0, 'ИТ');
  await pickFromCombobox(1, 'Инженер');
  await clickNext();
  fillHireDate();
  await clickNext();
  for (let i = 0; i < 4 && !screen.queryByRole('button', { name: CREATE }); i += 1) await clickNext();
  expect(screen.getByRole('button', { name: CREATE })).toBeInTheDocument();
}
