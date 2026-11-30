/**
 * Задача в календаре открывает свою карточку на доске (волна 1 доработок,
 * п.2): плашка в ячейке месяца, строка в окне дня и карточка ленты — ссылки
 * на `/tasks/board?card=<id>`; клик по плашке не всплывает в ячейку.
 *
 * Рендер БЕЗ `<Routes>`: виджет смонтирован всё время, поэтому `dblclick`
 * после перехода первого клика всё-таки доходит до ячейки (иначе AC-2
 * прошёл бы вхолостую на отсоединённом узле).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { format } from 'date-fns';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router-dom';

import { renderWithProviders } from '@/test/renderWithProviders';

const calendarApi = vi.hoisted(() => ({
  fetchCalendarTimeline: vi.fn(),
  fetchProductionCalendar: vi.fn(),
  fetchCalendarUserOptions: vi.fn(),
  fetchCalendarEvents: vi.fn(),
  createCalendarEvent: vi.fn(),
  updateCalendarEvent: vi.fn(),
  deleteCalendarEvent: vi.fn(),
  updateProductionDay: vi.fn(),
  rsvpCalendarEvent: vi.fn(),
}));
vi.mock('@/api/calendar', () => calendarApi);
vi.mock('@/api/hr', () => ({ fetchDepartments: vi.fn().mockResolvedValue([]) }));
vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({ activeProfile: { id: 1 }, isLoggedIn: true }),
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => false, atLeast: () => false }),
}));
vi.mock('@/lib/auth/companySwitch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/companySwitch')>()),
  companyFromHost: () => 'htq',
}));

import { CalendarWidget } from '../CalendarWidget';

let location: ReturnType<typeof useLocation>;
function LocationProbe() {
  location = useLocation();
  return null;
}

const TODAY = format(new Date(), 'yyyy-MM-dd');

beforeEach(() => {
  vi.clearAllMocks();
  calendarApi.fetchCalendarTimeline.mockResolvedValue({
    tasks: [{ id: 42, key: 'T-42', summary: 'Проверка', due_date: TODAY, start_date: null }],
    events: [],
  });
  calendarApi.fetchProductionCalendar.mockResolvedValue([]);
  calendarApi.fetchCalendarUserOptions.mockResolvedValue([]);
  calendarApi.fetchCalendarEvents.mockResolvedValue([]);
});

function renderWidget(initialView: 'month' | 'timeline' = 'month') {
  return renderWithProviders(
    <><CalendarWidget compact initialView={initialView} /><LocationProbe /></>,
    { route: '/myprofile' },
  );
}

/** Ячейка дня — прадед плашки: ячейка → список плашек → плашка. */
const cellOf = (chip: HTMLElement) => chip.parentElement!.parentElement as HTMLElement;

describe('CalendarWidget — задача открывает карточку', () => {
  it('клик по плашке задачи ведёт на /tasks/board?card=42 и не открывает окно дня', async () => {
    const user = userEvent.setup();
    renderWidget();
    await user.click(await screen.findByTitle('T-42: Проверка'));
    expect(location.pathname).toBe('/tasks/board');
    expect(location.search).toBe('?card=42');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('двойной клик по плашке не открывает создание события', async () => {
    // Окно дня или создания делает body pointer-events: none — проверку
    // userEvent отключаем, чтобы контрольный двойной клик дошёл до ячейки.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWidget();
    const chip = await screen.findByTitle('T-42: Проверка');
    const cell = cellOf(chip);
    await user.dblClick(chip);
    expect(chip.isConnected).toBe(true);
    expect(screen.queryByRole('dialog', { name: /Новое событие/ })).toBeNull();

    // Контроль: пустое место той же ячейки — обработчик ячейки жив.
    await user.dblClick(cell);
    expect(await screen.findByRole('dialog', { name: /Новое событие/ })).toBeInTheDocument();
  });

  it('в окне дня задача — ссылка на карточку', async () => {
    const user = userEvent.setup();
    renderWidget();
    const chip = await screen.findByTitle('T-42: Проверка');
    await user.click(cellOf(chip));
    const dialog = await screen.findByRole('dialog');
    const link = within(dialog).getByRole('link', { name: /T-42/ });
    expect(link).toHaveAttribute('href', '/tasks/board?card=42');
  });

  it('в режиме «Лента» задача — ссылка на карточку', async () => {
    renderWidget('timeline');
    await waitFor(() => expect(calendarApi.fetchCalendarTimeline).toHaveBeenCalled());
    const link = await screen.findByRole('link', { name: /T-42/ });
    expect(link).toHaveAttribute('href', '/tasks/board?card=42');
  });
});
