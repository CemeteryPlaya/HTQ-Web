/**
 * «Настроить меню» в сайдбаре профиля (волна 5, п.3, спека §2.3 AC-1…AC-17):
 * переключатели вместо ссылок, черновик, «Сбросить» / «Отмена» / «Готово»,
 * одна запись `settings_patch`, скрытые пункты в обычном режиме.
 */
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const api = vi.hoisted(() => ({
  get: vi.fn(() => Promise.reject(new Error('offline'))),
  patch: vi.fn(),
}));
vi.mock('@/api/client', () => ({ default: api }));

const levels: Record<string, string> = {};
const nodes: Record<string, string[]> = {};
const order = ['none', 'read', 'write', 'admin'];
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    company: 'demo',
    level: (m: string) => levels[m] ?? 'none',
    atLeast: (m: string, req: string) => order.indexOf(levels[m] ?? 'none') >= order.indexOf(req),
    scope: () => null,
    depth: () => [],
    can: (node: string, flag: string) => (nodes[node] ?? []).includes(flag) || (nodes['*'] ?? []).includes(flag),
    subordinateCompanies: [],
    isLoading: false,
  }),
}));
vi.mock('@/hooks/useContractsFreeze', () => ({
  useContractsFreeze: () => ({ frozen: true, frozenAt: null, comment: '', isLoading: false }),
}));
vi.mock('@/hooks/useServiceStatus', () => ({
  useServiceStatus: () => ({ isDisabled: () => false }),
}));
vi.mock('@/components/sound/SoundSettingsModal', () => ({
  SoundSettingsModal: ({ trigger }: { trigger: React.ReactNode }) => <>{trigger}</>,
}));
const toastSpy = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastSpy }));
const reportSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/apiError', async (orig) => ({
  ...(await orig<typeof import('@/lib/apiError')>()),
  reportApiError: reportSpy,
}));

import ProfileSidebar from '../ProfileSidebar';
import { MENU_ITEM_ID, NON_HIDEABLE } from '../sidebarPrefs';

const KEY = ['sidebar', 'hidden'].join('_');

function cacheProfile(hidden?: unknown, extra: Record<string, unknown> = {}) {
  const settings: Record<string, unknown> = { theme: 'dark', ...extra };
  if (hidden !== undefined) settings[KEY] = hidden;
  localStorage.setItem('cached_profile', JSON.stringify({
    id: 1, username: 'u', email: 'u@x', display_name: 'U', bio: '', roles: [], settings,
    created_at: '', updated_at: '',
  }));
}

function serverAnswers(hidden: string[] | null) {
  api.patch.mockImplementation(async () => ({
    data: {
      id: 1, username: 'u', email: 'u@x', display_name: 'U', bio: '', roles: [],
      settings: hidden === null ? { theme: 'dark' } : { theme: 'dark', [KEY]: hidden },
      created_at: '', updated_at: '',
    },
  }));
}

function lastPatch(): Record<string, unknown> {
  const form = api.patch.mock.calls.at(-1)![1] as FormData;
  expect([...form.keys()]).toEqual(['settings_patch']);
  return JSON.parse(String(form.get('settings_patch')));
}

const renderSidebar = () => renderWithProviders(<ProfileSidebar />, { route: '/myprofile' });
const openCustomize = () => userEvent.click(screen.getByRole('button', { name: 'Настроить меню' }));
const done = () => userEvent.click(screen.getByRole('button', { name: 'Готово' }));
const switchOf = (label: string) => screen.getByRole('switch', { name: label });
const menuLink = (href: string) => document.querySelector(`a[href="${href}"]`);

beforeEach(() => {
  localStorage.clear();
  api.patch.mockReset();
  toastSpy.success.mockReset();
  reportSpy.mockReset();
  for (const key of Object.keys(levels)) delete levels[key];
  for (const key of Object.keys(nodes)) delete nodes[key];
  serverAnswers(null);
});

describe('ProfileSidebar — «Настроить меню»', () => {
  it('кнопка «Настроить меню» — переключатели вместо ссылок, разделы раскрыты', async () => {
    localStorage.setItem('htq.profileSidebar.collapsedSections', JSON.stringify({ work: true }));
    renderSidebar();
    expect(menuLink('/calendar')).toBeNull();
    await openCustomize();
    // В режиме вход недоступен (выход — «Отмена»/«Готово»), фокус — на панели настройки.
    expect(screen.getByRole('button', { name: 'Настроить меню' })).toBeDisabled();
    expect(screen.getByRole('group', { name: 'Настройка меню' })).toHaveFocus();
    expect(switchOf('Календарь')).toHaveAttribute('aria-checked', 'true');
    expect(menuLink('/calendar')).toBeNull();
    expect(menuLink('/myprofile')).toBeNull();
    expect(JSON.parse(localStorage.getItem('htq.profileSidebar.collapsedSections')!)).toEqual({ work: true });
  });

  it('выключить «Календарь» и «Файлы отдела», «Готово» — один PATCH, кэш — ответ сервера', async () => {
    serverAnswers(['calendar', 'files']);
    const { queryClient } = renderSidebar();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await userEvent.click(switchOf('Файлы отдела'));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['calendar', 'files'] });
    await waitFor(() => expect(toastSpy.success).toHaveBeenCalledWith('Меню сохранено'));
    // Кэш профиля — ответ сервера: по нему меню перерисуется и без перезапроса.
    const cached = queryClient.getQueryData<{ settings: Record<string, unknown> }>(['profile']);
    expect(cached?.settings[KEY]).toEqual(['calendar', 'files']);
    expect(JSON.parse(localStorage.getItem('cached_profile')!).settings[KEY]).toEqual(['calendar', 'files']);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(menuLink('/calendar')).toBeNull();
    expect(menuLink('/files')).toBeNull();
    expect(menuLink('/settings')).not.toBeNull();
  });

  it('скрытый пункт не рисуется, не находится поиском, счётчик раздела меньше', async () => {
    renderSidebar();
    const before = within(screen.getByRole('button', { name: /^Работа/ })).getByText(/^\d+$/).textContent;
    localStorage.clear();
    cacheProfile(['calendar']);
    const view = renderSidebar();
    const header = within(view.container).getAllByRole('button', { name: /^Работа/ })[0];
    expect(Number(within(header).getByText(/^\d+$/).textContent)).toBe(Number(before) - 1);
    expect(view.container.querySelector('a[href="/calendar"]')).toBeNull();
    const search = within(view.container).getByPlaceholderText(/Поиск/);
    await userEvent.type(search, 'Календ');
    expect(view.container.querySelector('a[href="/calendar"]')).toBeNull();
    expect(within(view.container).getByText('Ничего не найдено')).toBeInTheDocument();
  });

  it('«Отмена» возвращает фокус на «Настроить меню»', async () => {
    renderSidebar();
    await openCustomize();
    await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(screen.getByRole('button', { name: 'Настроить меню' })).toHaveFocus();
  });

  it('права пришли, пока режим открыт: сохранённый кадровый пункт остаётся скрытым', async () => {
    cacheProfile(['hr-employees']);
    const view = renderSidebar();
    await openCustomize();
    expect(screen.queryByRole('switch', { name: 'Сотрудники' })).toBeNull();
    levels.hr = 'read';
    view.rerender(<ProfileSidebar />);
    expect(switchOf('Сотрудники')).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(switchOf('Календарь'));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['calendar', 'hr-employees'] });
  });

  it('profile и settings не скрываются ни при записи, ни при чтении', async () => {
    cacheProfile(['profile', 'settings', 'calendar']);
    renderSidebar();
    expect(menuLink('/myprofile')).not.toBeNull();
    expect(menuLink('/settings')).not.toBeNull();
    expect(menuLink('/calendar')).toBeNull();
    await openCustomize();
    expect(switchOf('Мой профиль')).toBeDisabled();
    expect(switchOf('Мой профиль')).toHaveAttribute('aria-checked', 'true');
    expect(switchOf('Настройки')).toBeDisabled();
    // Подсказка «всегда в меню» — текстом и связана с переключателем.
    const hint = screen.getAllByText('Этот пункт всегда в меню')[0];
    expect(switchOf('Мой профиль')).toHaveAttribute('aria-describedby', hint.id);
    await userEvent.click(switchOf('Файлы отдела'));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['calendar', 'files'] });
  });

  it('сохранённый недоступный id остаётся в записи', async () => {
    cacheProfile(['hr-employees']);
    renderSidebar();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['hr-employees', 'calendar'] });
  });

  it('«Сбросить» → «Готово» — null, всё видно', async () => {
    cacheProfile(['calendar']);
    serverAnswers(null);
    renderSidebar();
    await openCustomize();
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    expect(switchOf('Календарь')).toHaveAttribute('aria-checked', 'true');
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: null });
    await waitFor(() => expect(menuLink('/calendar')).not.toBeNull());
  });

  it('«Сбросить» забывает недоступные: один PATCH null', async () => {
    cacheProfile(['hr-employees']);
    renderSidebar();
    await openCustomize();
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: null });
  });

  it('«Сбросить», выключить «Файлы отдела» — только files', async () => {
    cacheProfile(['hr-employees', 'calendar']);
    renderSidebar();
    await openCustomize();
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    await userEvent.click(switchOf('Файлы отдела'));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['files'] });
  });

  it('«Сбросить» → «Отмена» → «Готово» без правок — запроса нет', async () => {
    cacheProfile(['hr-employees', 'calendar']);
    renderSidebar();
    await openCustomize();
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    await openCustomize();
    await done();
    expect(api.patch).not.toHaveBeenCalled();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(menuLink('/calendar')).toBeNull();
  });

  it('«Отмена» — без запроса, видимость прежняя', async () => {
    cacheProfile(['files']);
    renderSidebar();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(api.patch).not.toHaveBeenCalled();
    expect(menuLink('/calendar')).not.toBeNull();
    expect(menuLink('/files')).toBeNull();
  });

  it('«Готово» без изменений, после возврата и при другом порядке — без запроса', async () => {
    cacheProfile(['files', 'calendar']);
    renderSidebar();
    await openCustomize();
    await done();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await userEvent.click(switchOf('Календарь'));
    await done();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('мусор и profile в сохранённом не мешают и в запись не попадают', async () => {
    cacheProfile(['Calendar', 42, 'profile', 'files']);
    renderSidebar();
    expect(menuLink('/files')).toBeNull();
    expect(menuLink('/myprofile')).not.toBeNull();
    await openCustomize();
    await done();
    expect(api.patch).not.toHaveBeenCalled();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['calendar', 'files'] });
  });

  it('400 — тост ошибки, режим и черновик на месте, кнопки доступны', async () => {
    api.patch.mockRejectedValue({ response: { status: 400, data: { detail: 'bad' } } });
    renderSidebar();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await done();
    await waitFor(() => expect(reportSpy).toHaveBeenCalledTimes(1));
    expect(reportSpy.mock.calls[0][1]).toBe('Не удалось сохранить меню');
    expect(switchOf('Календарь')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: 'Готово' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Сбросить' })).toBeEnabled();
  });

  it('раздел со всеми скрытыми не рисуется, в режиме — есть', async () => {
    levels.users = 'admin';
    cacheProfile(['grafana', 'prometheus']);
    renderSidebar();
    expect(screen.queryByRole('button', { name: /^Мониторинг/ })).toBeNull();
    await openCustomize();
    expect(screen.getByRole('button', { name: /^Мониторинг/ })).toBeInTheDocument();
    expect(switchOf('Grafana')).toHaveAttribute('aria-checked', 'false');
  });

  it('каждый id отрисованного пункта подходит под MENU_ITEM_ID', async () => {
    for (const module of ['users', 'hr', 'tasks', 'messenger', 'conference', 'mail', 'cms', 'bpp', 'tender',
      'payroll', 'approvals', 'signoff', 'contracts', 'project', 'refdata']) levels[module] = 'admin';
    nodes['*'] = ['view', 'create', 'edit', 'delete'];
    const { container } = renderSidebar();
    const ids = [...container.querySelectorAll('[data-menu-id]')].map((el) => el.getAttribute('data-menu-id')!);
    expect(ids.length).toBeGreaterThan(20);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(MENU_ITEM_ID.test(id), id).toBe(true);

    await openCustomize();
    const switches = screen.getAllByRole('switch');
    expect(container.querySelectorAll('[data-menu-id]').length).toBe(switches.length);
    for (const sw of switches) {
      if (!(sw as HTMLButtonElement).disabled) fireEvent.click(sw);
    }
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const sent = new Set(lastPatch()[KEY] as string[]);
    expect(sent).toEqual(new Set(ids.filter((id) => !NON_HIDEABLE.includes(id))));
  }, 20000);

  it('поиск сужает строки, пункт без прав не появляется ни в одном режиме', async () => {
    renderSidebar();
    expect(menuLink('/hr/employees')).toBeNull();
    await openCustomize();
    await userEvent.type(screen.getByPlaceholderText(/Поиск/), 'Календ');
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(switchOf('Календарь')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Сотрудники' })).toBeNull();
  });

  it('поиск не теряет черновик: «Готово», пока выключенный пункт отфильтрован', async () => {
    renderSidebar();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await userEvent.type(screen.getByPlaceholderText(/Поиск/), 'Файлы');
    expect(screen.queryByRole('switch', { name: 'Календарь' })).toBeNull();
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: ['calendar'] });
  });

  it('поиск не теряет черновик: включённый обратно пункт отфильтрован — null', async () => {
    cacheProfile(['calendar']);
    renderSidebar();
    await openCustomize();
    await userEvent.click(switchOf('Календарь'));
    await userEvent.type(screen.getByPlaceholderText(/Поиск/), 'Файлы');
    expect(screen.queryByRole('switch', { name: 'Календарь' })).toBeNull();
    await done();
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(lastPatch()).toEqual({ [KEY]: null });
  });

  it('скрытый в кэше профиля — скрыт с первого кадра', () => {
    cacheProfile(['calendar']);
    renderSidebar();
    expect(menuLink('/calendar')).toBeNull();
    expect(menuLink('/files')).not.toBeNull();
  });

  it('звуковые настройки видны в обоих режимах без переключателя', async () => {
    renderSidebar();
    expect(screen.getByRole('button', { name: 'Звуки уведомлений' })).toBeInTheDocument();
    await act(async () => { await openCustomize(); });
    expect(screen.getByRole('button', { name: 'Звуки уведомлений' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Звуки уведомлений' })).toBeNull();
  });
});
