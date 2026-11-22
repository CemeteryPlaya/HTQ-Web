import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderWithProviders } from '@/test/renderWithProviders';

/**
 * «Личное дело: документы по должности» в диалоге должности.
 *
 * Отмеченные категории (МОЛ, медосмотр, диспансеры…) подбираются в личное
 * дело всем, кто работает на должности (`backend/apps/hr/personnel_file/
 * profile.py`). Список уходит целиком: снятая последняя галочка — `[]`, а не
 * пропуск поля (у бэкенда `None` — «не трогать»).
 *
 * Моки — тем же приёмом, что `HRPositionsServesSubsidiaries.test.tsx`.
 */

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    company: null,
    level: (m: string) => (m === 'hr' ? 'admin' : 'none'),
    atLeast: (m: string) => m === 'hr',
    scope: () => ({ kind: 'company', id: null }),
    depth: () => [],
    can: () => false,
    pageHidden: () => false,
    subordinateCompanies: [],
    inheritedFrom: [],
    isLoading: false,
    isError: false,
    refetch: () => {},
  }),
}));

vi.mock('@/api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

import api from '@/api/client';
import HRPositions from '../HRPositions';

const mockedApi = vi.mocked(api, true);

const LEVELS = [{ id: 1, level_number: 1, weight_from: 0, weight_to: 99, label: 'L1', color: '#8b5cf6' }];
const POSITIONS = [
  {
    id: 1, title: 'Кладовщик', department_id: 1, department_name: 'Склад', weight: 10, level: 1,
    grade: 3, is_system: false, is_manager: false, external_hierarchy: 'inherit',
    serves_subsidiaries: false, personnel_file_categories: ['mol'], permissions: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockedApi.get.mockImplementation(((url: string) => {
    if (url.includes('positions/levels')) return Promise.resolve({ data: LEVELS });
    if (url.includes('permissions-catalog')) {
      return Promise.resolve({ data: { hr_levels: [], permissions: [], level_presets: {} } });
    }
    if (url.includes('departments')) return Promise.resolve({ data: [{ id: 1, name: 'Склад' }] });
    if (url.includes('positions')) return Promise.resolve({ data: POSITIONS });
    return Promise.resolve({ data: [] });
  }) as never);
});

async function openEditDialog(user: ReturnType<typeof userEvent.setup>, title: string) {
  const card = await screen.findByText(title);
  const row = card.closest('div[class*="rounded-lg"]') as HTMLElement;
  await user.click(within(row).getByTitle(/редактировать|edit/i));
  return screen.findByRole('dialog');
}

describe('HRPositions — документы личного дела по должности', () => {
  it('галочки отражают должность и уходят списком при сохранении', async () => {
    mockedApi.put.mockResolvedValue({ data: {} });
    const user = userEvent.setup();
    renderWithProviders(<HRPositions />, { route: '/hr/positions' });
    const dialog = await openEditDialog(user, 'Кладовщик');

    const mol = within(dialog).getByRole('checkbox', { name: /Материально ответственное/ });
    const medical = within(dialog).getByRole('checkbox', { name: /медосмотр/i });
    expect(mol).toBeChecked();
    expect(medical).not.toBeChecked();

    await user.click(medical);
    await user.click(within(dialog).getByRole('button', { name: /сохранить|save/i }));
    await waitFor(() => expect(mockedApi.put).toHaveBeenCalled());
    expect(mockedApi.put.mock.calls[0][1]).toMatchObject({
      personnel_file_categories: ['mol', 'medical'],
    });
  });

  it('снятая последняя галочка уходит пустым списком', async () => {
    mockedApi.put.mockResolvedValue({ data: {} });
    const user = userEvent.setup();
    renderWithProviders(<HRPositions />, { route: '/hr/positions' });
    const dialog = await openEditDialog(user, 'Кладовщик');

    await user.click(within(dialog).getByRole('checkbox', { name: /Материально ответственное/ }));
    await user.click(within(dialog).getByRole('button', { name: /сохранить|save/i }));
    await waitFor(() => expect(mockedApi.put).toHaveBeenCalled());
    expect(mockedApi.put.mock.calls[0][1]).toMatchObject({ personnel_file_categories: [] });
  });
});
