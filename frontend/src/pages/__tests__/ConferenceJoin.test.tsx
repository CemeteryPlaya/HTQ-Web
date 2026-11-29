/**
 * Страница входа по ссылке-приглашению: строка «Вас пригласили…» стоит только
 * над рабочим приглашением — над сообщением «Ссылка не работает» она обещала
 * бы звонок, которого нет.
 */
import { render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '@/test/renderWithProviders';

import ConferenceJoin from '../ConferenceJoin';

const fetchInviteInfo = vi.fn();
vi.mock('@/api/conference', () => ({
  fetchInviteInfo: (token: string) => fetchInviteInfo(token),
  requestGuestToken: vi.fn(),
}));

const renderJoin = () =>
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <MemoryRouter initialEntries={['/join/abc']}>
        <Routes>
          <Route path="/join/:token" element={<ConferenceJoin />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  fetchInviteInfo.mockReset();
});

describe('ConferenceJoin — подзаголовок приглашения', () => {
  it('рабочая ссылка: «Вас пригласили присоединиться к звонку»', async () => {
    fetchInviteInfo.mockResolvedValue({
      title: 'Планёрка', allow_guests: true, expires_at: '2099-01-01T00:00:00Z', room_id: null, locale: '',
    });
    renderJoin();

    expect(await screen.findByText('Вас пригласили присоединиться к звонку')).toBeInTheDocument();
  });

  it('мёртвая ссылка: только «Ссылка не работает», без обещания звонка', async () => {
    fetchInviteInfo.mockRejectedValue(new Error('Приглашение истекло'));
    renderJoin();

    expect(await screen.findByText('Ссылка не работает')).toBeInTheDocument();
    expect(screen.getByText('Приглашение истекло')).toBeInTheDocument();
    expect(screen.queryByText('Вас пригласили присоединиться к звонку')).not.toBeInTheDocument();
  });
});
