/**
 * «Назад в профиль» на каждом состоянии страниц вне модулей и журнал HR в
 * `HRLayout` (волна 5, п.1; спека §2.2 п.1–4, AC-8…AC-13).
 *
 * Сторож маршрутов (`app/routing/__tests__/routeShell.test.ts`) видит только
 * шапки в исходнике; голый `div` загрузки без шапки и кнопку, спрятанную
 * условием, он не замечает. Эти случаи закрывает рендер каждого состояния:
 * загрузка (запрос висит), ошибка (запрос отклонён), «нет данных»,
 * «не найдено» и готовая страница.
 *
 * Шапка замокана (`data-testid="page-header"`): настоящая рисует на любом
 * адресе кнопку «Назад» (`common.back`), и проверка «своей кнопки «Назад» у
 * страницы нет» была бы непроверяема. Мок по `@/components/Header` закрывает
 * и относительный `../components/Header`: vitest мокает разрешённый файл.
 * Сайдбар профиля замокан: его параллельно меняет R5.3, а предмет теста —
 * оболочка состояний, а не сайдбар.
 */
import type React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/Header', () => ({ Header: () => <header data-testid="page-header" /> }));
vi.mock('@/components/profile/ProfileSidebar', () => ({ default: () => <nav data-testid="profile-sidebar" /> }));
vi.mock('@/components/hr/HRLayout', () => {
  const HRLayoutMock = ({ title, children }: { title?: React.ReactNode; children?: React.ReactNode }) => (
    <div data-testid="hr-layout"><h1>{title}</h1>{children}</div>
  );
  return { default: HRLayoutMock, HRLayout: HRLayoutMock };
});

vi.mock('@/api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/api/hr', () => ({ fetchMyEmployeeCard: vi.fn() }));
vi.mock('@/api/conference', () => ({
  getSession: vi.fn(),
  getTranscript: vi.fn(),
  downloadTranscript: vi.fn(),
}));
vi.mock('@/features/messenger/api/messengerApi', () => ({
  messengerApi: { admin: { getAllRooms: vi.fn(), getRoomMessages: vi.fn() } },
}));

// Тяжёлое содержимое готовых страниц — не предмет теста.
vi.mock('@/components/hr/EmployeeCardView', () => ({ EmployeeCardView: () => <div data-testid="employee-card" /> }));
vi.mock('@/components/hr/ShareEmployeeDialog', () => ({ ShareEmployeeDialog: () => null }));
vi.mock('@/components/admin/UserEditDialog', () => ({ UserEditDialog: () => null }));
vi.mock('@/components/profile/MonitoringWidget', () => ({ default: () => null }));
vi.mock('@/components/mail/CorporateMailSettings', () => ({ CorporateMailSettings: () => null }));
vi.mock('@/i18n', () => ({ default: { changeLanguage: vi.fn(), language: 'ru', t: (key: string) => key } }));

import api from '@/api/client';
import { fetchMyEmployeeCard } from '@/api/hr';
import { getSession, getTranscript } from '@/api/conference';
import { messengerApi } from '@/features/messenger/api/messengerApi';

import MyEmployeeCard from '../MyEmployeeCard';
import HRLogs from '../hr/HRLogs';
import ConferenceSessionDetail from '../conference/ConferenceSessionDetail';
import AdminUsers from '../AdminUsers';
import AdminChats from '../AdminChats';
import AdminContacts from '../AdminContacts';
import AdminInfrastructure from '../AdminInfrastructure';
import Settings from '../Settings';

const pending = () => new Promise<never>(() => {});
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), {
  response: { status, data: { detail: 'отказ' } },
});

const apiGet = vi.mocked(api.get);

/** Ровно одна ссылка «Назад в профиль», и ведёт она в профиль. */
async function expectBackToProfileOnce() {
  const links = await screen.findAllByRole('link', { name: 'Назад в профиль' });
  expect(links).toHaveLength(1);
  expect(links[0]).toHaveAttribute('href', '/myprofile');
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('MyEmployeeCard', () => {
  it('загрузка, ошибка и готовая — одна ссылка в профиль, своей кнопки «Назад» нет', async () => {
    vi.mocked(fetchMyEmployeeCard).mockImplementation(pending);
    const loading = renderWithProviders(<MyEmployeeCard />, { route: '/employee/me' });
    expect(screen.getByText('Загрузка...')).toBeInTheDocument();
    await expectBackToProfileOnce();
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull();
    loading.unmount();

    vi.mocked(fetchMyEmployeeCard).mockRejectedValue(httpError(404));
    const failed = renderWithProviders(<MyEmployeeCard />, { route: '/employee/me' });
    expect(await screen.findByText('Карточка сотрудника не найдена.')).toBeInTheDocument();
    await expectBackToProfileOnce();
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull();
    failed.unmount();

    vi.mocked(fetchMyEmployeeCard).mockResolvedValue({ id: 1, full_name: 'Иван Петров' } as never);
    renderWithProviders(<MyEmployeeCard />, { route: '/employee/me' });
    expect(await screen.findByRole('heading', { name: 'Иван Петров' })).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull();
  });

  it('в ошибке ссылки внутри фразы нет', async () => {
    vi.mocked(fetchMyEmployeeCard).mockRejectedValue(httpError(404));
    renderWithProviders(<MyEmployeeCard />, { route: '/employee/me' });
    const phrase = await screen.findByText('Карточка сотрудника не найдена.');
    expect(phrase.querySelector('a')).toBeNull();
    expect(phrase.closest('a')).toBeNull();
  });
});

describe('HRLogs', () => {
  it('рендерится в HRLayout с заголовком журнала, своей шапки нет', async () => {
    apiGet.mockResolvedValue({ data: [] } as never);
    renderWithProviders(<HRLogs />, { route: '/hr/logs' });
    const layout = await screen.findByTestId('hr-layout');
    expect(within(layout).getByRole('heading', { name: 'Журнал действий' })).toBeInTheDocument();
    expect(screen.queryByTestId('page-header')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Назад в профиль' })).toBeNull();
  });
});

describe('ConferenceSessionDetail', () => {
  const renderSession = () => renderWithProviders(
    <Routes>
      <Route path="/conference/history/:sessionId" element={<ConferenceSessionDetail />} />
    </Routes>,
    { route: '/conference/history/7' },
  );
  const session = {
    id: 7,
    room_id: 'r-7',
    title: 'Планёрка',
    created_by_name: 'Пётр',
    started_at: '2026-11-30T10:00:00Z',
    ended_at: '2026-11-30T10:30:00Z',
    duration_sec: 1800,
    recording_state: 'purged',
    expires_at: null,
    participants: [],
    error: '',
    purged_at: '2026-12-01T10:00:00Z',
    playable: false,
    recording_url: null,
    download_url: null,
    poster_url: null,
  };

  beforeEach(() => {
    vi.mocked(getTranscript).mockResolvedValue({ session_id: 7, state: 'none', segments: [] } as never);
  });

  it('загрузка, «не найдена» и готовая — ссылка в профиль', async () => {
    vi.mocked(getSession).mockImplementation(pending);
    const loading = renderSession();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
    loading.unmount();

    vi.mocked(getSession).mockRejectedValue(httpError(404));
    const missing = renderSession();
    expect(await screen.findByText('Встреча не найдена или у вас нет к ней доступа')).toBeInTheDocument();
    await expectBackToProfileOnce();
    missing.unmount();

    vi.mocked(getSession).mockResolvedValue(session as never);
    renderSession();
    expect(await screen.findByRole('heading', { name: 'Планёрка' })).toBeInTheDocument();
    await expectBackToProfileOnce();
  });

  it('«К списку встреч» на «не найдена» и готовой странице на месте', async () => {
    vi.mocked(getSession).mockRejectedValue(httpError(404));
    const missing = renderSession();
    expect(await screen.findByRole('link', { name: 'К списку встреч' }))
      .toHaveAttribute('href', '/conference?tab=history');
    missing.unmount();

    vi.mocked(getSession).mockResolvedValue(session as never);
    renderSession();
    expect(await screen.findByRole('link', { name: 'К списку встреч' }))
      .toHaveAttribute('href', '/conference?tab=history');
  });
});

describe('AdminUsers', () => {
  it('загрузка и ошибка — шапка, ссылка в профиль, прежний текст', async () => {
    apiGet.mockImplementation(pending);
    const loading = renderWithProviders(<AdminUsers />, { route: '/admin/users' });
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
    loading.unmount();

    apiGet.mockRejectedValue(httpError(403));
    renderWithProviders(<AdminUsers />, { route: '/admin/users' });
    expect(await screen.findByText('Access Denied')).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
  });
});

describe('AdminInfrastructure', () => {
  it('загрузка и ошибка — шапка, ссылка в профиль, прежний текст', async () => {
    apiGet.mockImplementation(pending);
    const loading = renderWithProviders(<AdminInfrastructure />, { route: '/admin/infrastructure' });
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
    loading.unmount();

    apiGet.mockRejectedValue(httpError(403));
    renderWithProviders(<AdminInfrastructure />, { route: '/admin/infrastructure' });
    expect(await screen.findByText('Доступ закрыт')).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
  });
});

describe('AdminChats', () => {
  const rooms = [{
    id: 5,
    room_type: 'group',
    title: 'Отдел продаж',
    created_at: '2026-11-01T10:00:00Z',
    participants: [],
  }];

  it('загрузка и ошибка — шапка, ссылка в профиль, прежний текст', async () => {
    vi.mocked(messengerApi.admin.getAllRooms).mockImplementation(pending);
    const loading = renderWithProviders(<AdminChats />, { route: '/admin/chats' });
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
    loading.unmount();

    vi.mocked(messengerApi.admin.getAllRooms).mockRejectedValue(httpError(403));
    renderWithProviders(<AdminChats />, { route: '/admin/chats' });
    expect(await screen.findByText('В доступе отказано')).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
  });

  it('список и открытый чат — ровно одна ссылка в профиль', async () => {
    vi.mocked(messengerApi.admin.getAllRooms).mockResolvedValue(rooms as never);
    vi.mocked(messengerApi.admin.getRoomMessages).mockResolvedValue([] as never);
    renderWithProviders(<AdminChats />, { route: '/admin/chats' });

    expect(await screen.findByRole('heading', { name: 'Управление чатами' })).toBeInTheDocument();
    await expectBackToProfileOnce();

    await userEvent.click(screen.getByRole('button', { name: 'Просмотр истории' }));
    expect(await screen.findByText('Нет сообщений в этом чате.')).toBeInTheDocument();
    await expectBackToProfileOnce();

    const roomHeading = screen.getByRole('heading', { level: 2, name: /Отдел продаж/ });
    const backToList = within(roomHeading.parentElement!.parentElement!).getAllByRole('button')[0];
    await userEvent.click(backToList);
    expect(await screen.findByRole('heading', { name: 'Управление чатами' })).toBeInTheDocument();
    await expectBackToProfileOnce();
  });
});

describe('AdminContacts', () => {
  const byUrl = (contacts: () => Promise<unknown>) => (url: string) => (
    url.includes('contact-requests') ? contacts() : Promise.resolve({ data: { id: 1 } })
  );

  it.each([
    ['загрузка', () => pending(), 'Загрузка...'],
    ['ошибка 403', () => Promise.reject(httpError(403)), 'В доступе отказано'],
    ['ошибка 500', () => Promise.reject(httpError(500)), 'Внутренняя ошибка сервера'],
    ['нет данных', () => Promise.resolve({ data: null }), 'Данные не получены'],
  ])('загрузка, 403, 500 и «нет данных» — шапка, ссылка в профиль, прежний текст: %s', async (_name, contacts, text) => {
    apiGet.mockImplementation(byUrl(contacts) as never);
    renderWithProviders(<AdminContacts />, { route: '/manage/contacts' });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
  });
});

describe('Settings', () => {
  it('без профиля в кэше загрузка и ошибка — шапка, ссылка в профиль, прежний текст', async () => {
    expect(window.localStorage.getItem('cached_profile')).toBeNull();

    apiGet.mockImplementation(pending);
    const loading = renderWithProviders(<Settings />, { route: '/settings' });
    expect(screen.getByText('Загрузка...')).toBeInTheDocument();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
    loading.unmount();

    apiGet.mockRejectedValue(httpError(500));
    renderWithProviders(<Settings />, { route: '/settings' });
    await waitFor(() => expect(screen.getByText('Ошибка загрузки профиля')).toBeInTheDocument());
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    await expectBackToProfileOnce();
  });
});
