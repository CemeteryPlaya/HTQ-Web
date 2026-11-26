/**
 * Модуль «Объекты» (25.11): численность «ЦО / на объектах» со ссылками в
 * реестр, действующие объекты (закрытые — по переключателю), новый объект из
 * формы, карточка объекта с людьми и правкой.
 */
import React from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SiteCard, SiteDetail, SitesOverview, SiteTrip } from '@/api/sites';
import SiteDetailPage from '@/features/sites/SiteDetailPage';
import SitesPage from '@/features/sites/SitesPage';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/Footer', () => ({ Footer: () => null }));
vi.mock('@/components/BackToProfile', () => ({ BackToProfile: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({ list: vi.fn(), one: vi.fn(), create: vi.fn(), patch: vi.fn(), options: vi.fn() }));
vi.mock('@/api/sites', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/sites')>()),
  fetchSites: api.list,
  fetchSite: api.one,
  createSite: api.create,
  patchSite: api.patch,
  fetchSiteProjectOptions: api.options,
}));

const site = (over: Partial<SiteCard> = {}): SiteCard => ({
  id: 1, name: 'Аккудук', code: 'AKK-01', region: 'Кыргызстан', address: 'Таласская обл.',
  description: '', status: 'active', headcount: 3, ...over,
});

const overview = (over: Partial<SitesOverview> = {}): SitesOverview => ({
  available: true,
  items: [site(), site({ id: 2, name: 'Карагандинская ТЭЦ-3', code: null, status: 'closed', headcount: 0 })],
  totals: { office: 6, sites: 3, total: 9 },
  can_create: true, can_edit: true, ...over,
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderAt(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/objects" element={<SitesPage />} />
      <Route path="/objects/:id" element={<SiteDetailPage />} />
      <Route path="*" element={<LocationProbe />} />
    </Routes>,
    { route },
  );
}

describe('SitesPage', () => {
  beforeEach(() => {
    api.list.mockReset().mockResolvedValue(overview());
    api.one.mockReset();
    api.create.mockReset();
    api.patch.mockReset();
    api.options.mockReset().mockResolvedValue({ available: false, reason: null, items: [] });
  });

  it('численность ЦО и объектов — ссылками в реестр; закрытые — по переключателю', async () => {
    const user = userEvent.setup();
    renderAt('/objects');
    const totals = await screen.findByRole('list', { name: 'Численность' });
    expect(within(totals).getByRole('link', { name: /Центральный офис\s*6/ }))
      .toHaveAttribute('href', '/hr/employees?placement=office');
    expect(within(totals).getByRole('link', { name: /На объектах\s*3/ }))
      .toHaveAttribute('href', '/hr/employees?placement=site');

    expect(screen.getByRole('button', { name: /Аккудук/ })).toHaveTextContent('Сотрудников: 3');
    expect(screen.queryByRole('button', { name: /Карагандинская ТЭЦ-3/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Все, с закрытыми/ }));
    expect(screen.getByRole('button', { name: /Карагандинская ТЭЦ-3/ })).toHaveTextContent('Закрыт');
  });

  it('новый объект — из формы, затем его карточка', async () => {
    const user = userEvent.setup();
    api.create.mockResolvedValue(site({ id: 7, name: 'Экибастузская ГРЭС-2', headcount: 0 }));
    api.one.mockResolvedValue({ ...site({ id: 7, name: 'Экибастузская ГРЭС-2', headcount: 0 }),
      employees: [], can_create: true, can_edit: true });
    renderAt('/objects');
    await user.click(await screen.findByRole('button', { name: 'Новый объект' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Укажите название объекта');

    await user.type(within(dialog).getByLabelText('Название'), 'Экибастузская ГРЭС-2');
    await user.type(within(dialog).getByLabelText('Страна, регион'), 'Павлодарская обл.');
    await user.selectOptions(within(dialog).getByLabelText('Статус'), 'suspended');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({
      name: 'Экибастузская ГРЭС-2', code: null, region: 'Павлодарская обл.', address: null,
      description: '', status: 'suspended',
    }));
    // Новый объект открывается своей карточкой (`/objects/7`).
    await waitFor(() => expect(api.one).toHaveBeenCalledWith(7));
  });

  it('без права заводить — кнопки нет', async () => {
    api.list.mockResolvedValue(overview({ can_create: false }));
    renderAt('/objects');
    await screen.findByRole('button', { name: /Аккудук/ });
    expect(screen.queryByRole('button', { name: 'Новый объект' })).not.toBeInTheDocument();
  });

  it('с проекта на проект: кто приехал, кто уехал, «Командировать» (25.11)', async () => {
    const trip = (over: Partial<SiteTrip>): SiteTrip => ({
      id: 31, url: '/hr/business-trips/31', employee_id: 4, full_name: 'Валиев Руслан',
      position_title: 'Электромонтажник', department_name: 'Монтаж', home_site_id: 3,
      home_site_name: 'Экибастузская ГРЭС-2', to_site_id: 1, destination: 'Аккудук (Кыргызстан)',
      date_from: '2026-11-24', date_to: '2026-12-02', days: 9, purpose: 'Усиление бригады',
      state: 'now', ...over,
    });
    const detail: SiteDetail = {
      ...site(), can_create: true, can_edit: true, can_send_trip: true,
      employees: [{
        id: 11, first_name: 'Тимур', last_name: 'Ермеков', middle_name: null, email: 'e@htq.kz',
        phone: null, status: 'active', position: { id: 3, title: 'Прораб' },
        department: { id: 2, name: 'Монтаж' }, absence: null,
      }],
      trips: [
        trip({}),
        trip({ id: 32, full_name: 'Дюсенов Марат', home_site_id: null, home_site_name: null,
          department_name: 'ОД', state: 'pending' }),
      ],
      outgoing: [trip({ id: 33, full_name: 'Ермеков Тимур', home_site_id: 1, home_site_name: 'Аккудук',
        to_site_id: 3, destination: 'Экибастузская ГРЭС-2 (Павлодарская обл.)', state: 'planned' })],
    };
    api.one.mockResolvedValue(detail);
    renderAt('/objects/1');

    const arrived = await screen.findByRole('region', { name: 'Приехали в командировку' });
    expect(within(arrived).getByText('с объекта «Экибастузская ГРЭС-2»')).toBeInTheDocument();
    expect(within(arrived).getByText('На объекте сейчас')).toBeInTheDocument();
    expect(within(arrived).getByText('ЦО · ОД')).toBeInTheDocument();
    expect(within(arrived).getByText('На согласовании')).toBeInTheDocument();

    const left = screen.getByRole('region', { name: 'Уехали в командировку' });
    expect(within(left).getByText('Экибастузская ГРЭС-2 (Павлодарская обл.)')).toBeInTheDocument();
    expect(within(left).getByText('Уедет')).toBeInTheDocument();

    const staff = screen.getByRole('region', { name: 'Сотрудники объекта' });
    expect(within(staff).getByRole('link', { name: /Командировать/ }))
      .toHaveAttribute('href', '/hr/business-trips?new=1&employee_id=11');
    expect(screen.getByRole('link', { name: /Командировать сюда/ }))
      .toHaveAttribute('href', '/hr/business-trips?new=1&site_id=1');
  });

  it('у объекта в списке — сколько сейчас в командировке', async () => {
    api.list.mockResolvedValue(overview({
      items: [site({ on_trip: 2 })], totals: { office: 6, sites: 3, total: 9, on_trips: 2 },
    }));
    renderAt('/objects');
    expect(await screen.findByRole('button', { name: /Аккудук/ })).toHaveTextContent('в командировке: 2');
    expect(screen.getByRole('link', { name: /В командировках на объектах\s*2/ })).toBeInTheDocument();
  });

  it('карточка объекта: люди, текущее отсутствие и правка', async () => {
    const user = userEvent.setup();
    const detail: SiteDetail = {
      ...site(), can_create: true, can_edit: true,
      employees: [{
        id: 11, first_name: 'Тимур', last_name: 'Ермеков', middle_name: null, email: 'e@htq.kz',
        phone: null, status: 'active', position: { id: 3, title: 'Электромонтажник' },
        department: { id: 2, name: 'Монтаж' },
        absence: { kind: 'leave', leave_kind: 'unpaid', label: 'В отпуске без содержания до 29.11',
          date_from: '2026-11-24', date_to: '2026-11-29' },
      }],
    };
    api.one.mockResolvedValue(detail);
    api.patch.mockResolvedValue(site({ status: 'suspended' }));
    renderAt('/objects/1');
    expect(await screen.findByRole('heading', { name: 'Аккудук' })).toBeInTheDocument();
    const staff = screen.getByRole('region', { name: 'Сотрудники объекта' });
    expect(within(staff).getByText('Ермеков Тимур')).toBeInTheDocument();
    expect(within(staff).getByText('В отпуске без содержания до 29.11')).toBeInTheDocument();
    expect(within(staff).getByRole('link', { name: /Открыть в реестре/ }))
      .toHaveAttribute('href', '/hr/employees?placement=site&site=1');

    await user.click(screen.getByRole('button', { name: 'Изменить' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Название')).toHaveValue('Аккудук');
    await user.selectOptions(within(dialog).getByLabelText('Статус'), 'suspended');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(1, expect.objectContaining({
      name: 'Аккудук', code: 'AKK-01', status: 'suspended',
    })));
  });

  // «Объекты» ↔ «Проекты» (26.11).
  const PROJECT = { ref: 'f2b0c1d2-0000-4000-8000-000000000015', board_id: 5, code: 'П-015',
    name: 'ЖК Нурлы Жол', label: 'П-015 ЖК Нурлы Жол' };

  it('в списке объектов — коды «Проектов», поиск — и по проекту', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue(overview({ items: [site({ projects: [PROJECT] }), site({ id: 3, name: 'Шымкент' })] }));
    renderAt('/objects');
    const card = await screen.findByRole('button', { name: /Аккудук/ });
    expect(within(card).getByText('П-015')).toHaveAttribute('title', 'П-015 ЖК Нурлы Жол');
    await user.type(screen.getByRole('searchbox'), 'Нурлы');
    expect(screen.queryByRole('button', { name: /Шымкент/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Аккудук/ })).toBeInTheDocument();
  });

  it('форма объекта: «Проекты» галочками уходят набором project_refs', async () => {
    const user = userEvent.setup();
    api.options.mockResolvedValue({ available: true, reason: null, items: [
      { ref: PROJECT.ref, code: 'П-015', name: 'ЖК Нурлы Жол', status: 'active' },
      { ref: 'f2b0c1d2-0000-4000-8000-000000000016', code: 'П-016', name: 'ПС Шымкент', status: 'active' },
    ] });
    api.create.mockResolvedValue(site({ id: 7, name: 'Нарын' }));
    api.one.mockResolvedValue({ ...site({ id: 7, name: 'Нарын' }), employees: [], can_create: true, can_edit: true });
    renderAt('/objects');
    await user.click(await screen.findByRole('button', { name: 'Новый объект' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Название'), 'Нарын');
    const group = await within(dialog).findByRole('group', { name: 'Проекты' });
    await user.click(within(group).getAllByRole('checkbox')[0]);
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Нарын', project_refs: [PROJECT.ref] })));
  });

  it('карточка объекта: «Проекты» и коды проектов у командировок', async () => {
    api.one.mockResolvedValue({
      ...site({ projects: [PROJECT] }), can_create: true, can_edit: true, employees: [],
      trips: [{
        id: 31, url: '/hr/business-trips/31', employee_id: 4, full_name: 'Валиев Руслан',
        position_title: null, department_name: 'Монтаж', home_site_id: 3,
        home_site_name: 'Экибастузская ГРЭС-2', home_projects: ['П-012'], to_site_id: 1,
        to_projects: ['П-015'], destination: 'Аккудук', date_from: '2026-11-24',
        date_to: '2026-12-02', days: 9, purpose: '', state: 'now',
      }],
      outgoing: [],
    } as SiteDetail);
    renderAt('/objects/1');
    expect(await screen.findByText('П-015 ЖК Нурлы Жол')).toBeInTheDocument();
    const arrived = screen.getByRole('region', { name: 'Приехали в командировку' });
    expect(within(arrived).getByText('с объекта «Экибастузская ГРЭС-2» (П-012)')).toBeInTheDocument();
  });
});
