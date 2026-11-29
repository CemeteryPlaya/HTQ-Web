/**
 * Производственный календарь: пустой раздел шаблонов недели не показывается,
 * у исключений года подписан только сокращённый день — служебного кода
 * `holiday` в строках нет.
 */
import React from 'react';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/hr/HRLayout', () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div><h1>{title}</h1>{children}</div>
  ),
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true }),
}));

const api = vi.hoisted(() => ({ templates: vi.fn(), year: vi.fn(), patterns: vi.fn() }));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  fetchWeekTemplates: api.templates,
  fetchCalendarYear: api.year,
  fetchShiftPatterns: api.patterns,
}));

import HRProductionCalendar from '../HRProductionCalendar';

describe('HRProductionCalendar', () => {
  beforeEach(() => {
    api.templates.mockReset().mockResolvedValue([]);
    api.patterns.mockReset().mockResolvedValue([]);
    api.year.mockReset().mockResolvedValue([
      { day: '2026-01-01', type: 'holiday', hours: 0, note: 'Новый год' },
      { day: '2026-03-07', type: 'short', hours: 7, note: 'Предпраздничный' },
    ]);
  });

  it('без шаблонов недели раздела нет; подпись — только у сокращённого дня', async () => {
    renderWithProviders(<HRProductionCalendar />);
    expect(await screen.findByText('Новый год')).toBeInTheDocument();
    expect(screen.queryByText('Шаблоны рабочей недели')).not.toBeInTheDocument();
    expect(screen.queryByText('holiday')).not.toBeInTheDocument();
    expect(screen.getAllByText('сокращённый день')).toHaveLength(1);
  });

  it('шаблоны есть — раздел виден', async () => {
    api.templates.mockResolvedValue([{ id: 1, name: 'Пятидневка', is_default: true, days: [] }]);
    renderWithProviders(<HRProductionCalendar />);
    expect(await screen.findByText('Пятидневка')).toBeInTheDocument();
    expect(screen.getByText('Шаблоны рабочей недели')).toBeInTheDocument();
  });
});
