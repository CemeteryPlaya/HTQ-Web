/**
 * Рабочая шапка: без слогана сайта и без отдельной кнопки-значка мессенджера —
 * число непрочитанных стоит у пункта «Чаты». Гостю слоган остаётся.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const profileState = { isLoggedIn: true };

vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: () => ({
    activeProfile: profileState.isLoggedIn ? { department: null } : null,
    isLoggedIn: profileState.isLoggedIn,
  }),
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    atLeast: (module: string) => module === 'messenger',
  }),
}));
vi.mock('@/hooks/useContractsFreeze', () => ({ useContractsFreeze: () => ({ frozen: false }) }));
vi.mock('@/components/companies/CompanySwitcher', () => ({ CompanySwitcher: () => null }));
vi.mock('@/components/companies/ArchivedCompanyBanner', () => ({ ArchivedCompanyBanner: () => null }));
vi.mock('../NotificationsViewer', () => ({ NotificationsViewer: () => null }));
vi.mock('../LanguageSwitcher', () => ({ LanguageSwitcher: () => null }));
// Окно создания рисуется, когда открыто: проверки общего окна (ревью 30.11,
// п.11) смотрят, одно ли оно и какие подстановки получило.
vi.mock('../tasks/CreateTaskModal', () => ({
  CreateTaskModal: ({ open, defaultDepartment, defaultProject }: {
    open: boolean; defaultDepartment?: number; defaultProject?: number;
  }) => (open ? (
    <div role="dialog" data-testid="create-task"
      data-department={defaultDepartment ?? ''} data-project={defaultProject ?? ''} />
  ) : null),
}));
vi.mock('../GlobalSearch', () => ({ GlobalSearch: () => <div data-testid="global-search" /> }));
vi.mock('@/features/messenger/MessengerBadge', () => ({
  MessengerNotifier: () => null,
  MessengerBadge: () => <span data-testid="unread">3</span>,
}));

import { Header } from '../Header';
import { closeCreateTask, getCreateTaskSnapshot, openCreateTask } from '@/lib/tasks/createTaskDialog';

const SLOGAN = 'Construction services in energy sector';

const navigateRef: { current: NavigateFunction | null } = { current: null };
function Navigator() {
  navigateRef.current = useNavigate();
  return null;
}

/** Шапка, поле ввода рядом и навигатор — переходы внутри MemoryRouter. */
function mountWithNavigator(route = '/tasks/board') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <Header />
      <input aria-label="поле" />
      <Navigator />
    </MemoryRouter>,
  );
}

const ctrlK = (target: Element) => fireEvent.keyDown(target, { key: 'k', ctrlKey: true });

function mount() {
  return render(
    <MemoryRouter initialEntries={['/myprofile']}>
      <Header />
    </MemoryRouter>,
  );
}

describe('Header', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('вошедшему — без слогана и без отдельной ссылки-значка в мессенджер', async () => {
    profileState.isLoggedIn = true;
    mount();
    // Отложенные элементы шапки появляются через 1,2 с.
    await act(async () => { vi.advanceTimersByTime(1500); });
    vi.useRealTimers();

    expect(screen.queryByText(SLOGAN)).toBeNull();

    const unread = await screen.findByTestId('unread');
    const chats = unread.closest('a');
    expect(chats).not.toBeNull();
    expect(chats).toHaveAttribute('href', '/messenger');
    expect(chats).toHaveTextContent('Чаты');
    // Ссылка в мессенджер в ряду одна — пункт «Чаты».
    const nav = chats!.closest('nav')!;
    expect(nav.querySelectorAll('a[href="/messenger"]')).toHaveLength(1);
  });

  it('гостю слоган остаётся', () => {
    profileState.isLoggedIn = false;
    mount();
    expect(screen.getByText(SLOGAN)).toBeInTheDocument();
  });

  // Общее окно создания задачи (ревью 30.11, п.11; спека волны 1 §2.6 п.2–4).
  describe('окно создания задачи', () => {
    beforeEach(() => {
      vi.useRealTimers();
      profileState.isLoggedIn = true;
    });
    afterEach(() => { closeCreateTask(); });

    it('Ctrl+K в поле ввода окно не открывает', async () => {
      mountWithNavigator();
      const field = screen.getByLabelText('поле');
      field.focus();
      // Браузерное действие Ctrl+K (фокус в адресную строку) гасится и в поле:
      // `fireEvent` возвращает false, если обработчик позвал `preventDefault`.
      expect(ctrlK(field)).toBe(false);
      expect(getCreateTaskSnapshot().open).toBe(false);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(screen.queryByTestId('create-task')).toBeNull();
    });

    it('Ctrl+K вне поля открывает одно окно, повтор его не закрывает и не дублирует', async () => {
      mountWithNavigator();
      ctrlK(document.body);
      expect(await screen.findByTestId('create-task')).toBeInTheDocument();
      // При открытом окне — ничего, и браузерное действие тоже не срабатывает.
      expect(ctrlK(document.body)).toBe(false);
      expect(getCreateTaskSnapshot().open).toBe(true);
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      expect(screen.getByTestId('create-task')).toHaveAttribute('data-department', '');
    });

    it('openCreateTask({department: 5}) передаёт отдел окну', async () => {
      mountWithNavigator();
      act(() => openCreateTask({ department: 5 }));
      expect(await screen.findByTestId('create-task')).toHaveAttribute('data-department', '5');
      act(() => closeCreateTask());
      act(() => openCreateTask({ project: 9 }));
      const dialog = await screen.findByTestId('create-task');
      expect(dialog).toHaveAttribute('data-project', '9');
      expect(dialog).toHaveAttribute('data-department', '');
    });

    it('уход на другой pathname закрывает окно, смена ?card= — нет', async () => {
      mountWithNavigator('/tasks/board');
      act(() => openCreateTask());
      expect(await screen.findByTestId('create-task')).toBeInTheDocument();

      act(() => { navigateRef.current!('/tasks/board?card=5'); });
      expect(getCreateTaskSnapshot().open).toBe(true);
      expect(screen.getByTestId('create-task')).toBeInTheDocument();

      act(() => { navigateRef.current!('/myprofile'); });
      expect(getCreateTaskSnapshot().open).toBe(false);
      expect(screen.queryByTestId('create-task')).toBeNull();
    });

    it('размонтирование шапки закрывает окно', async () => {
      const view = mountWithNavigator();
      act(() => openCreateTask());
      expect(await screen.findByTestId('create-task')).toBeInTheDocument();
      view.unmount();
      expect(getCreateTaskSnapshot().open).toBe(false);
    });

    it('«/» в поле ввода не запускает поиск', async () => {
      mountWithNavigator();
      const field = screen.getByLabelText('поле');
      field.focus();
      fireEvent.keyDown(field, { key: '/' });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(screen.queryByTestId('global-search')).toBeNull();
      // Контроль: вне поля «/» поиск открывает.
      field.blur();
      fireEvent.keyDown(document.body, { key: '/' });
      expect(await screen.findByTestId('global-search')).toBeInTheDocument();
    });
  });
});
