/**
 * Клик по desktop-уведомлению о сообщении ведёт в этот чат (H-16);
 * число непрочитанных — у пункта «Чаты», без отдельной кнопки-значка.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();
const fakeSocket = {
  on: (event: string, fn: Handler) => { handlers.set(event, fn); },
  off: (event: string) => { handlers.delete(event); },
};

vi.mock('./api/socket', () => ({ getMessengerSocket: () => fakeSocket }));
vi.mock('./api/messengerApi', () => ({
  messengerApi: { getUnreadCount: vi.fn().mockResolvedValue({ total: 1 }) },
}));
vi.mock('@/lib/auth/profileStorage', () => ({ getAccessToken: () => 'token' }));

const shown: Array<{ title: string; tag?: string; onClick?: () => void }> = [];
vi.mock('@/lib/notifications/desktop', () => ({
  requestDesktopPermission: vi.fn(),
  showDesktopNotification: (opts: { title: string; tag?: string; onClick?: () => void }) => {
    shown.push(opts);
    return true;
  },
}));

import { MessengerBadge, MessengerNotifier } from './MessengerBadge';

function LocationProbe({ out }: { out: { path: string } }) {
  const loc = useLocation();
  out.path = loc.pathname + loc.search;
  return null;
}

function mount(route: string, Component: React.ComponentType = MessengerNotifier) {
  const out = { path: '' };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Component />
        <LocationProbe out={out} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return out;
}

const message = (id: string) => ({
  room_id: 4,
  message: { id, sender: { full_name: 'Иванов' }, content: JSON.stringify({ text: 'привет' }) },
});

describe('MessengerNotifier — desktop-уведомление', () => {
  beforeEach(() => {
    shown.length = 0;
    handlers.clear();
  });

  it('у уведомления есть onClick, и он открывает чат сообщения', async () => {
    const out = mount('/tasks');
    await waitFor(() => expect(handlers.has('message_new')).toBe(true));

    act(() => handlers.get('message_new')!(message('m1')));

    expect(shown).toHaveLength(1);
    expect(shown[0].tag).toBe('messenger-room-4');
    expect(typeof shown[0].onClick).toBe('function');

    act(() => shown[0].onClick!());
    expect(out.path).toBe('/messenger?room=4');
  });

  it('на странице мессенджера уведомление не показывается', async () => {
    mount('/messenger');
    await waitFor(() => expect(handlers.has('message_new')).toBe(true));

    act(() => handlers.get('message_new')!(message('m2')));
    expect(shown).toHaveLength(0);
  });
});

describe('MessengerBadge — число непрочитанных', () => {
  it('показывает число и не является отдельной ссылкой в мессенджер', async () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/tasks']}>
          <MessengerBadge />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('1')).toBeInTheDocument();
    expect(container.querySelector('a')).toBeNull();
  });

  it('уведомитель ничего не рисует', async () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/tasks']}>
          <MessengerNotifier />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(handlers.has('message_new')).toBe(true));
    expect(container).toBeEmptyDOMElement();
  });
});
