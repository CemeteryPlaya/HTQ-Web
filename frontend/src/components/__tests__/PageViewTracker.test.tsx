/**
 * `PageViewTracker` — шаблон открытой страницы на сервер (волна 6, п.4;
 * спека §2.4, AC-5, AC-8…AC-11). `useActiveProfile` здесь замокан;
 * настоящий хук и ворота оболочки — в `PageViewTrackerGate.test.tsx`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { StrictMode } from 'react';
import { act, render } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { PageViewTracker } from '@/components/PageViewTracker';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { companyFromHost } from '@/lib/auth/companySwitch';
import { getAccessToken } from '@/lib/auth/profileStorage';
import { resetPageViewDedup } from '@/lib/pageViews/pageViews';

vi.mock('@/lib/auth/companySwitch', () => ({ companyFromHost: vi.fn(() => 'group') }));
vi.mock('@/lib/auth/profileStorage', () => ({ getAccessToken: vi.fn(() => 'T') }));
vi.mock('@/hooks/useActiveProfile', () => ({ useActiveProfile: vi.fn(() => ({ isLoggedIn: true })) }));

const ENDPOINT = '/api/users/v1/page-views';

let fetchSpy: MockInstance<typeof fetch>;

const pageViewCalls = () => fetchSpy.mock.calls.filter(([u]) => u === ENDPOINT);
const bodies = () => pageViewCalls().map(([, init]) => (init as RequestInit).body);

let go: (to: string) => void = () => {};

function Nav() {
  const navigate = useNavigate();
  go = (to: string) => navigate(to);
  return null;
}

function tree(path: string) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <PageViewTracker />
      <Nav />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  resetPageViewDedup();
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  vi.mocked(getAccessToken).mockReturnValue('T');
  vi.mocked(companyFromHost).mockReturnValue('group');
  vi.mocked(useActiveProfile).mockReturnValue({ isLoggedIn: true } as never);
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PageViewTracker', () => {
  it('адрес с параметрами запроса и хешем — только шаблон', () => {
    render(tree('/tasks/42?card=7#x'));
    expect(bodies()).toEqual(['{"route":"/tasks/:id"}']);
    const serialized = JSON.stringify(fetchSpy.mock.calls);
    expect(serialized).not.toContain('42');
    expect(serialized).not.toContain('card');
    expect(serialized).not.toContain('#x');
  });

  it('переходы: отсев по шаблону, ?card= не считается, через 5 с снова', () => {
    render(tree('/tasks/123'));
    expect(bodies()).toEqual(['{"route":"/tasks/:id"}']);

    act(() => go('/tasks/456'));
    expect(bodies()).toHaveLength(1);

    act(() => go('/calendar'));
    expect(bodies()).toEqual(['{"route":"/tasks/:id"}', '{"route":"/calendar"}']);

    act(() => go('/calendar?card=1'));
    expect(bodies()).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    act(() => go('/tasks/789'));
    expect(bodies()).toEqual([
      '{"route":"/tasks/:id"}',
      '{"route":"/calendar"}',
      '{"route":"/tasks/:id"}',
    ]);
  });

  it('StrictMode — одна отправка', () => {
    render(<StrictMode>{tree('/calendar')}</StrictMode>);
    expect(bodies()).toEqual(['{"route":"/calendar"}']);
  });

  it('рендерит пустой узел', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/calendar']}>
        <PageViewTracker />
      </MemoryRouter>,
    );
    expect(container.innerHTML).toBe('');
  });

  it('первая страница после входа уходит при появлении токена', () => {
    vi.mocked(useActiveProfile).mockReturnValue({ isLoggedIn: false } as never);
    vi.mocked(getAccessToken).mockReturnValue(null);
    const { rerender } = render(tree('/myprofile'));
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.mocked(useActiveProfile).mockReturnValue({ isLoggedIn: true } as never);
    vi.mocked(getAccessToken).mockReturnValue('T');
    rerender(tree('/myprofile'));
    expect(bodies()).toEqual(['{"route":"/myprofile"}']);

    rerender(tree('/myprofile'));
    expect(bodies()).toEqual(['{"route":"/myprofile"}']);
  });
});

describe('место в App.tsx', () => {
  it('импорт и тег внутри BrowserRouter и AppShellGate, между UiStyleScope и AppRoutes', () => {
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.resolve(HERE, '../../App.tsx'), 'utf-8');

    expect(source).toContain("import { PageViewTracker } from '@/components/PageViewTracker'");

    const tag = source.indexOf('<PageViewTracker />');
    expect(tag).toBeGreaterThan(-1);
    expect(tag).toBeGreaterThan(source.indexOf('<UiStyleScope />'));
    expect(tag).toBeGreaterThan(source.indexOf('<BrowserRouter'));
    expect(tag).toBeLessThan(source.indexOf('<AppRoutes />'));

    const open = source.lastIndexOf('<AppShellGate>', tag);
    expect(open).toBeGreaterThan(-1);
    expect(open).toBeLessThan(tag);
    const close = source.indexOf('</AppShellGate>', open);
    expect(close).toBeGreaterThan(tag);
  });
});
