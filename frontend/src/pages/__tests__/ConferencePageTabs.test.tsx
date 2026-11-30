/**
 * Вкладки раздела `/conference` управляются параметром `?tab=` (волна 1
 * доработок, п.5). Здесь же — проверки вкладок «Сегодня / Идут сейчас»,
 * переехавшие со старой страницы `/conference/history`: обе берут данные из
 * /overview, пустая вкладка говорит, что пуста, а не показывает вечный
 * скелет. История встреч грузится только на своей вкладке и только на хосте
 * компании.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const fetchOverview = vi.fn();
const listSessions = vi.fn();
vi.mock('@/api/conference', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/conference')>()),
  fetchOverview: () => fetchOverview(),
  listSessions: (params: unknown) => listSessions(params),
}));

const apiGet = vi.fn();
vi.mock('@/api/client', () => ({
  default: { get: (url: string) => apiGet(url), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/auth/profileStorage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/profileStorage')>()),
  getAccessToken: () => 'employee-token',
}));

const companyFromHost = vi.fn<(host: string) => string | null>();
vi.mock('@/lib/auth/companySwitch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/companySwitch')>()),
  companyFromHost: (host: string) => companyFromHost(host),
}));

// Шапка и кнопка «назад» тянут свои запросы и контексты — к предмету теста
// отношения не имеют.
vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/BackToProfile', () => ({ BackToProfile: () => null }));

import ConferencePage from '../ConferencePage';

let location: ReturnType<typeof useLocation>;
function LocationProbe() {
  location = useLocation();
  return null;
}

const OVERVIEW = {
  server_time: '2026-08-25T09:00:00Z',
  today: [{
    event_id: 1, room_id: 'room-1', title: 'Планёрка',
    start_at: '2026-08-25T10:00:00Z', end_at: '2026-08-25T11:00:00Z',
    status: 'live', session_id: 5, is_organizer: true, participant_count: 3,
  }],
  active: [],
};

const renderAt = (route: string) => renderWithProviders(
  <>
    <Routes>
      <Route path="/conference" element={<ConferencePage />} />
    </Routes>
    <LocationProbe />
  </>,
  { route },
);

describe('ConferencePage — вкладки по ?tab=', () => {
  beforeEach(() => {
    fetchOverview.mockReset().mockResolvedValue(OVERVIEW);
    listSessions.mockReset().mockResolvedValue({
      items: [], total: 0, page: 1, pages: 1, limit: 25, recorded_total: 0, active_total: 0,
    });
    apiGet.mockReset().mockResolvedValue({ data: {} });
    companyFromHost.mockReset().mockReturnValue('htq');
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('вкладка «Сегодня» показывает сегодняшнюю встречу', async () => {
    renderAt('/conference?tab=today');
    expect(await screen.findByText('Планёрка')).toBeInTheDocument();
  });

  it('«Идут сейчас» пустая и пишет ?tab=live', async () => {
    const user = userEvent.setup();
    renderAt('/conference?tab=today');
    await user.click(await screen.findByRole('tab', { name: /Идут сейчас/i }));
    await waitFor(() => {
      expect(screen.getByText(/Сейчас никто не разговаривает/i)).toBeInTheDocument();
    });
    await waitFor(() => expect(location.search).toBe('?tab=live'));
  });

  it('пока сводка грузится, «Сегодня встреч нет» не показывается', async () => {
    // Ответ зависает, пока тест не решит его отпустить, — иначе не отличить
    // «загрузка» от «данные уже пришли пустыми».
    let resolveOverview: (value: unknown) => void = () => {};
    fetchOverview.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOverview = resolve;
    }));
    renderAt('/conference?tab=today');

    expect(screen.queryByText(/Сегодня встреч нет/i)).not.toBeInTheDocument();

    resolveOverview({ server_time: '2026-08-25T09:00:00Z', today: [], active: [] });
    await waitFor(() => {
      expect(screen.getByText(/Сегодня встреч нет/i)).toBeInTheDocument();
    });
  });

  it('?tab=history на хосте компании грузит историю по 25', async () => {
    renderAt('/conference?tab=history');
    expect(await screen.findByRole('tab', { name: /История/i, selected: true })).toBeInTheDocument();
    await waitFor(() => expect(listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 25, page: 1 })));
  });

  it('на /conference история не грузится', async () => {
    renderAt('/conference');
    await waitFor(() => expect(fetchOverview).toHaveBeenCalled());
    expect(screen.getByRole('tab', { selected: true })).toHaveAttribute(
      'id', expect.stringMatching(/create$/));
    expect(listSessions).not.toHaveBeenCalled();
  });

  it('на голом домене ?tab=history ничего не грузит', async () => {
    companyFromHost.mockReturnValue(null);
    renderAt('/conference?tab=history');
    expect(await screen.findByRole('tab', { name: /История/i, selected: true })).toBeInTheDocument();
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('cms/v1/conference/config'));
    expect(listSessions).not.toHaveBeenCalled();
  });
});
