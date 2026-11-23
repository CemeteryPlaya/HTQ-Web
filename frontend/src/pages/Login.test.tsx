import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import Login from './Login';

vi.mock('../components/Header', () => ({ Header: () => null }));
vi.mock('../components/Footer', () => ({ Footer: () => null }));
vi.mock('../components/LoginForm', () => ({
  default: ({ onLogin }: { onLogin: () => void }) => (
    <button type="button" onClick={onLogin}>войти</button>
  ),
}));

function Here() {
  const loc = useLocation();
  return <div data-testid="here">{loc.pathname + loc.search + loc.hash}</div>;
}

function renderAt(state: unknown) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Here />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Login', () => {
  it('после входа возвращает на адрес целиком: путь, query и hash', async () => {
    renderAt({ from: { pathname: '/tasks/board', search: '?card=5', hash: '#c' } });
    await userEvent.click(screen.getByRole('button', { name: 'войти' }));
    expect(screen.getByTestId('here').textContent).toBe('/tasks/board?card=5#c');
  });

  it('без параметров адреса возвращает на путь', async () => {
    renderAt({ from: { pathname: '/tasks/board' } });
    await userEvent.click(screen.getByRole('button', { name: 'войти' }));
    expect(screen.getByTestId('here').textContent).toBe('/tasks/board');
  });

  it('без from ведёт в профиль', async () => {
    renderAt(undefined);
    await userEvent.click(screen.getByRole('button', { name: 'войти' }));
    expect(screen.getByTestId('here').textContent).toBe('/myprofile');
  });
});
