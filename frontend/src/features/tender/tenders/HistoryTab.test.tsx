/**
 * Вкладка «История» тендера (ревью 22.11, M-20): журнал изменений с
 * подписями действий тендера и активность выбранного участника на портале.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '@/test/renderWithProviders';

import { TenderHistoryTab } from './HistoryTab';
import type { Invitation } from './api';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ default: { get } }));

const invitation = (id: string, name: string): Invitation => ({
  id, name, email: `${id}@sup.kz`, counterparty_id: null, prospect_id: null, status: 'opened',
  sent_at: null, first_opened_at: null, revoked_at: null, max_devices: 1, allowed_actions: [],
});

describe('TenderHistoryTab', () => {
  it('журнал тендера и события портала по участнику', async () => {
    get.mockImplementation((url: string) => {
      if (url.endsWith('tenders/tn-1/history')) {
        return Promise.resolve({
          data: [{ id: 'a1', action: 'published', actor_id: 951, actor_name: 'Иван Тестов',
            changes: {}, comment: '', created_at: '2026-11-20T09:00:00+00:00' }],
        });
      }
      if (url.endsWith('invitations/i1/events')) {
        return Promise.resolve({
          data: [{ id: 'e1', kind: 'bound', ip: '10.0.0.1', user_agent: '', meta: {},
            created_at: '2026-11-20T10:00:00+00:00' }],
        });
      }
      if (url.endsWith('invitations/i2/events')) {
        return Promise.resolve({
          data: [{ id: 'e2', kind: 'file_uploaded', ip: '10.0.0.2', user_agent: '',
            meta: { name: 'kp.pdf' }, created_at: '2026-11-20T11:00:00+00:00' }],
        });
      }
      return Promise.resolve({ data: [] });
    });
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TenderHistoryTab tenderId="tn-1" invitations={[invitation('i1', 'ТОО «Альфа»'), invitation('i2', 'ТОО «Бета»')]} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Опубликован, ссылки выпущены')).toBeInTheDocument();
    expect(screen.getByText('Иван Тестов')).toBeInTheDocument();
    expect(await screen.findByText('Устройство привязано')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.1')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('combobox', { name: 'Участник' }));
    await userEvent.click(await screen.findByRole('option', { name: /ТОО «Бета»/ }));
    expect(await screen.findByText('Файл КП загружен')).toBeInTheDocument();
    expect(screen.getByText('kp.pdf')).toBeInTheDocument();
  });

  it('без участников — подсказка вместо пустой таблицы', async () => {
    get.mockResolvedValue({ data: [] });
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TenderHistoryTab tenderId="tn-2" invitations={[]} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Участников пока нет/)).toBeInTheDocument();
  });
});
