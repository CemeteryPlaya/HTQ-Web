/**
 * Экраны «Нет доступа» (H-20) и 404 (M-41): по-русски, называют раздел, есть
 * выход — «Назад» и «На главную».
 */
import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/hooks/use-language-transition', () => ({ useLanguageTransition: () => false }));

import NotFound from '../NotFound';
import { NoAccess } from '../NoAccess';
import { sectionFor } from '../noAccessSections';

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('NoAccess', () => {
  const renderAt = (path: string, ui: ReactElement, entries: string[] = [path]) =>
    render(
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <Routes>
          <Route path="/start" element={<div>откуда пришли</div>} />
          <Route path="/myprofile" element={<div>главная</div>} />
          <Route path="*" element={ui} />
        </Routes>
      </MemoryRouter>,
    );

  it('называет раздел и нужный уровень', () => {
    renderAt('/bpp/invoices', <NoAccess requires={{ module: 'bpp', level: 'read' }} />);

    expect(screen.getByRole('heading', { name: 'Нет доступа' })).toBeInTheDocument();
    expect(screen.getByText('У вас нет доступа к разделу «Бюджет, закупки и оплаты».')).toBeInTheDocument();
    expect(screen.getByText(/Нужен уровень доступа «просмотр»/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/myprofile');
  });

  it('неизвестный раздел — общий текст, страница закрыта ролью — своё пояснение', () => {
    renderAt('/something/else', <NoAccess />);

    expect(screen.getByText('У вас нет доступа к этой странице.')).toBeInTheDocument();
    expect(screen.getByText(/Страница закрыта для вашей роли/)).toBeInTheDocument();
  });

  it('«Назад» возвращает туда, откуда пришли', async () => {
    renderAt('/admin/users', <NoAccess requires={{ module: 'users', level: 'admin' }} />, ['/start', '/admin/users']);

    await userEvent.click(screen.getByRole('button', { name: 'Назад' }));

    expect(await screen.findByText('откуда пришли')).toBeInTheDocument();
  });

  it('«Назад» по прямой ссылке ведёт на главную, а не из приложения', async () => {
    renderAt('/admin/users', <NoAccess requires={{ module: 'users', level: 'admin' }} />);

    await userEvent.click(screen.getByRole('button', { name: 'Назад' }));

    expect(await screen.findByText('главная')).toBeInTheDocument();
  });

  it('sectionFor — по первому сегменту, без ложных совпадений', () => {
    expect(sectionFor('/hr/employees')?.key).toBe('hr');
    expect(sectionFor('/holding')?.key).toBe('holding');
    expect(sectionFor('/hrx')).toBeNull();
  });
});

describe('NotFound', () => {
  it('по-русски и с кнопкой на главную', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <MemoryRouter initialEntries={['/nope']}>
        <NotFound />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Страница не найдена' })).toBeInTheDocument();
    expect(screen.queryByText(/Oops/)).not.toBeInTheDocument();
    // Гость — на лендинг.
    expect(screen.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/');
  });
});
