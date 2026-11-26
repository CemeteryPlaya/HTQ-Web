/**
 * «Объекты» на карточке «Проекта» (26.11): объекты и численность; ссылка на
 * карточку объекта — тому, кто видит модуль «Объекты».
 */
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import { ProjectSitesSection } from './ProjectSitesSection';

const api = vi.hoisted(() => ({ sites: vi.fn() }));
vi.mock('@/api/sites', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/sites')>()),
  fetchProjectSites: api.sites,
}));
const perms = vi.hoisted(() => ({ nodes: new Set<string>() }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: (node: string) => perms.nodes.has(node) }),
}));

const ITEMS = [
  { id: 2, name: 'Аккудук', region: 'Кыргызстан', status: 'active', is_primary: true, headcount: 12 },
  { id: 3, name: 'Экибастуз', region: null, status: 'active', is_primary: false, headcount: 0 },
];

describe('ProjectSitesSection', () => {
  beforeEach(() => {
    perms.nodes = new Set();
    api.sites.mockReset().mockResolvedValue({ available: true, items: ITEMS });
  });

  it('объекты с численностью; держателю «Объектов» — ссылкой на карточку', async () => {
    perms.nodes = new Set(['hr.sites']);
    renderWithProviders(<ProjectSitesSection projectId="p-1" />);
    expect(await screen.findByRole('link', { name: 'Аккудук' })).toHaveAttribute('href', '/objects/2');
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(api.sites).toHaveBeenCalledWith('p-1');
  });

  it('без доступа к «Объектам» — названия без ссылок', async () => {
    renderWithProviders(<ProjectSitesSection projectId="p-1" />);
    expect(await screen.findByText('Аккудук')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('объектов нет — где их связать', async () => {
    api.sites.mockResolvedValue({ available: true, items: [] });
    renderWithProviders(<ProjectSitesSection projectId="p-1" />);
    expect(await screen.findByText(/Связать — в форме объекта/)).toBeInTheDocument();
  });
});
