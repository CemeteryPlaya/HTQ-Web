/** «Где работать» заявки и вакансии (26.11): ЦО или объект, закрытые — нет. */
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import { SiteField } from '../SiteField';

const api = vi.hoisted(() => ({ sites: vi.fn() }));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchWorkSites: api.sites,
}));

const SITES = {
  available: true,
  items: [
    { id: 4, name: 'Аккудук', region: 'Кыргызстан', status: 'active' },
    { id: 5, name: 'Карагандинская ТЭЦ-3', region: null, status: 'closed' },
  ],
};

describe('SiteField', () => {
  beforeEach(() => { api.sites.mockReset().mockResolvedValue(SITES); });

  it('ЦО и действующие объекты; закрытого в выборе нет', async () => {
    renderWithProviders(<SiteField id="s" value="" onChange={vi.fn()} />);
    expect(await screen.findByRole('option', { name: 'Аккудук · Кыргызстан' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Центральный офис' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Карагандинская/ })).not.toBeInTheDocument();
  });

  it('уже выбранный закрытый объект виден', async () => {
    renderWithProviders(<SiteField id="s" value="5" onChange={vi.fn()} />);
    expect(await screen.findByRole('option', { name: 'Карагандинская ТЭЦ-3' })).toBeInTheDocument();
  });

  it('модуль «Задачи» выключен — поля нет', async () => {
    api.sites.mockResolvedValue({ available: false, items: [] });
    const { container } = renderWithProviders(<SiteField id="s" value="" onChange={vi.fn()} />);
    await vi.waitFor(() => expect(api.sites).toHaveBeenCalled());
    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
