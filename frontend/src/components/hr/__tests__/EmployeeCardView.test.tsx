/**
 * Шапка карточки сотрудника: статус — подписью, как в списке сотрудников,
 * а не кодом с сервера («active»).
 */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { EmployeeCard } from '@/api/hr';
import { renderWithProviders } from '@/test/renderWithProviders';

import { EmployeeCardView } from '../EmployeeCardView';

const card = (status: string): EmployeeCard => ({
  id: 2, user_id: null, first_name: 'Аскар', last_name: 'Тулегенов', middle_name: null,
  full_name: 'Тулегенов Аскар', avatar_url: null, bio: null, status,
  hire_date: null, termination_date: null, email: null, phone: null,
  department: null, position: null, manager: null, subordinates: [], pmos: [],
});

describe('EmployeeCardView — статус', () => {
  it('код статуса переведён: active → «Активен», on_leave → «В отпуске»', () => {
    const { unmount } = renderWithProviders(<EmployeeCardView card={card('active')} mode="public" />);
    expect(screen.getByText('Активен')).toBeInTheDocument();
    expect(screen.queryByText('active')).not.toBeInTheDocument();
    unmount();

    renderWithProviders(<EmployeeCardView card={card('on_leave')} mode="public" />);
    expect(screen.getByText('В отпуске')).toBeInTheDocument();
  });

  it('незнакомый код показывается как есть', () => {
    renderWithProviders(<EmployeeCardView card={card('probation')} mode="public" />);
    expect(screen.getByText('probation')).toBeInTheDocument();
  });
});
