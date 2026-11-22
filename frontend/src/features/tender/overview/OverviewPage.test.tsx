/**
 * «Обзор» раздела «Тендеры» (ревью 22.11, H-22): карточки «что ждёт меня» и
 * чипы статусов — ссылки на реестры с тем же отбором (число совпадает с
 * `total` реестра, это проверяет сервер); блока без права нет.
 */
import { render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '@/test/renderWithProviders';

import TenderOverviewPage from './OverviewPage';
import type { TenderOverview } from './api';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ default: { get } }));

function serve(data: TenderOverview) {
  get.mockResolvedValue({ data });
}

function renderPage() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <MemoryRouter>
        <TenderOverviewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const BUYER: TenderOverview = {
  requests: { total: 5, by_status: { draft: 2, rework: 1, approved: 1, in_tender: 1 }, can_create: true },
  tenders: {
    total: 4, by_status: { intake: 2, opened: 1, on_approval: 1 },
    queues: { to_open: 1, award: 1, delivery: 0 }, can_create: true,
  },
  approvals: { pending: 0 },
};

const stat = (key: string) => document.querySelector(`[data-stat="${key}"]`) as HTMLAnchorElement;

describe('TenderOverviewPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('закупщик: очереди со ссылками на реестры и «Создать заявку»', async () => {
    serve(BUYER);
    renderPage();
    expect(await screen.findByText('К вскрытию')).toBeInTheDocument();
    expect(get.mock.calls[0][0]).toContain('tender/v1/overview');

    expect(stat('to_open')).toHaveAttribute('href', '/tender/tenders?queue=to_open');
    expect(stat('award')).toHaveAttribute('href', '/tender/tenders?queue=award');
    expect(stat('delivery')).toHaveAttribute('href', '/tender/tenders?queue=delivery');
    expect(stat('intake')).toHaveAttribute('href', '/tender/tenders?status=intake');
    expect(stat('rework')).toHaveAttribute('href', '/tender/requests?status=rework');
    expect(stat('approved')).toHaveAttribute('href', '/tender/requests?status=approved');
    expect(stat('approvals')).toHaveAttribute('href', '/signoff');
    expect(stat('intake')).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: /Создать заявку/ })).toHaveAttribute('href', '/tender/requests/new');
  });

  it('чипы статусов — только ненулевые, ссылкой на реестр со статусом', async () => {
    serve(BUYER);
    renderPage();
    await screen.findByText('Заявки на тендер — 5');
    const chip = document.querySelector('[data-chip="in_tender"]') as HTMLAnchorElement;
    expect(chip).toHaveAttribute('href', '/tender/requests?status=in_tender');
    expect(document.querySelector('[data-chip="closed"]')).toBeNull();
    expect(screen.getByText('Тендеры — 4')).toBeInTheDocument();
  });

  it('проверяющий: без блока заявок, без «Создать» и без очередей черновиков', async () => {
    serve({
      tenders: { total: 1, by_status: { on_approval: 1 }, queues: { to_open: 0, award: 0, delivery: 0 }, can_create: false },
      approvals: { pending: 2 },
    });
    renderPage();
    expect(await screen.findByText('Ждут моего решения')).toBeInTheDocument();
    expect(stat('approvals')).toHaveTextContent('2');
    expect(stat('drafts')).toBeNull();
    expect(stat('approved')).toBeNull();
    expect(screen.queryByText(/Заявки на тендер/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Создать заявку/ })).toBeNull();
  });

  it('ни одного блока — объяснение вместо пустой страницы', async () => {
    serve({});
    renderPage();
    expect(await screen.findByText('В разделе нет документов, доступных вашей роли.')).toBeInTheDocument();
  });
});
