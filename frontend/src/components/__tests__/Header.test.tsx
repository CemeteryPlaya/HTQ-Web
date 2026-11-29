/**
 * Рабочая шапка: без слогана сайта и без отдельной кнопки-значка мессенджера —
 * число непрочитанных стоит у пункта «Чаты». Гостю слоган остаётся.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
vi.mock('../tasks/CreateTaskModal', () => ({ CreateTaskModal: () => null }));
vi.mock('../GlobalSearch', () => ({ GlobalSearch: () => null }));
vi.mock('@/features/messenger/MessengerBadge', () => ({
  MessengerNotifier: () => null,
  MessengerBadge: () => <span data-testid="unread">3</span>,
}));

import { Header } from '../Header';

const SLOGAN = 'Construction services in energy sector';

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
});
