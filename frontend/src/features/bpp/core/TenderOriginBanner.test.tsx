/**
 * Плашка «Создано из тендера» (ревью 22.11, H-23): объясняет замок T-07 у ЗЗ
 * и происхождение договора и счёта; ссылка — только если реестр тендерного
 * модуля нашёл документ с ТОЧНО этим номером (право и видимость — его).
 */
import { render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '@/test/renderWithProviders';

import { TenderOriginBanner } from './TenderOriginBanner';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ default: { get } }));

const nodes = vi.hoisted(() => ({ value: {} as Record<string, string[]> }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    can: (node: string, flag: string) => (nodes.value[node] ?? []).includes(flag),
  }),
}));

function renderBanner(kind: 'request' | 'agreement' | 'invoice', number: string) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <MemoryRouter>
        <TenderOriginBanner kind={kind} number={number} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('TenderOriginBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nodes.value = {};
  });

  it('счёт: номер тендера и ссылка на карточку по точному совпадению номера', async () => {
    nodes.value = { 'tender.tenders': ['view'] };
    get.mockResolvedValue({
      data: { results: [{ id: 'x', number: 'ТН-2026-0000111' }, { id: 'tn-1', number: 'ТН-2026-000011' }] },
    });
    renderBanner('invoice', 'ТН-2026-000011');

    expect(screen.getByText('Счёт создан из тендера ТН-2026-000011')).toBeInTheDocument();
    expect(screen.getByText(/приёмку поставки и сканы закрывающих/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Открыть тендер/ }))
      .toHaveAttribute('href', '/tender/tenders/tn-1');
    expect(get.mock.calls[0][0]).toContain('tender/v1/tenders');
    expect(get.mock.calls[0][1]).toEqual({ params: { q: 'ТН-2026-000011', page_size: 5 } });
  });

  it('ЗЗ: замок T-07 объяснён, ссылка — на тендерную заявку', async () => {
    nodes.value = { 'tender.requests': ['view'] };
    get.mockResolvedValue({ data: { results: [{ id: 'zt-7', number: 'ЗТ-2026-000007' }] } });
    renderBanner('request', 'ЗТ-2026-000007');

    expect(screen.getByText('Заявка создана из тендерной заявки ЗТ-2026-000007')).toBeInTheDocument();
    expect(screen.getByText(/правка, отправка, отзыв, отмена и файлы здесь закрыты/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Открыть заявку/ }))
      .toHaveAttribute('href', '/tender/requests/zt-7');
  });

  it('без права на тендеры — текст без ссылки и без запроса', () => {
    renderBanner('agreement', 'ТН-2026-000011');
    expect(screen.getByText('Договор создан из тендера ТН-2026-000011')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('реестр не нашёл (чужой тендер) — без ссылки', async () => {
    nodes.value = { 'tender.tenders': ['view'] };
    get.mockResolvedValue({ data: { results: [] } });
    renderBanner('agreement', 'ТН-2026-000011');
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole('link')).toBeNull();
  });
});
