/**
 * `/messenger?room=<id>` открывает чат (H-16): и при входе на страницу, и
 * при переходе на ссылку, когда мессенджер уже открыт.
 */
import React from 'react';
import { act, render } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { messengerRoomPath, parseRoomParam, useRoomDeepLink } from './roomDeepLink';

function Probe({ onOpen, nav }: { onOpen: (id: number) => void; nav: { current: NavigateFunction | null; search: string } }) {
  useRoomDeepLink(onOpen);
  nav.current = useNavigate();
  nav.search = useLocation().search;
  return null;
}

function mount(route: string) {
  const onOpen = vi.fn();
  const nav = { current: null as NavigateFunction | null, search: '' };
  render(
    <React.StrictMode>
      <MemoryRouter initialEntries={[route]}>
        <Probe onOpen={onOpen} nav={nav} />
      </MemoryRouter>
    </React.StrictMode>,
  );
  return { onOpen, nav };
}

describe('parseRoomParam', () => {
  it('принимает только целое положительное', () => {
    expect(parseRoomParam('4')).toBe(4);
    expect(parseRoomParam(' 12 ')).toBe(12);
    expect(parseRoomParam(null)).toBeNull();
    expect(parseRoomParam('')).toBeNull();
    expect(parseRoomParam('0')).toBeNull();
    expect(parseRoomParam('-3')).toBeNull();
    expect(parseRoomParam('4abc')).toBeNull();
    expect(parseRoomParam('1.5')).toBeNull();
  });

  it('messengerRoomPath строит ту же ссылку, что читает страница', () => {
    expect(messengerRoomPath(4)).toBe('/messenger?room=4');
  });
});

describe('useRoomDeepLink', () => {
  it('открывает комнату из ?room= при монтировании и убирает параметр', () => {
    const { onOpen, nav } = mount('/messenger?room=4&x=1');
    expect(onOpen).toHaveBeenCalledWith(4);
    expect(new Set(onOpen.mock.calls.map((c) => c[0]))).toEqual(new Set([4]));
    expect(nav.search).toBe('?x=1');
  });

  it('без параметра ничего не открывает', () => {
    const { onOpen } = mount('/messenger');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('мусорный параметр не открывает комнату, но убирается из адреса', () => {
    const { onOpen, nav } = mount('/messenger?room=abc');
    expect(onOpen).not.toHaveBeenCalled();
    expect(nav.search).toBe('');
  });

  it('открывает комнату при переходе на ссылку, когда страница уже открыта', () => {
    const { onOpen, nav } = mount('/messenger?room=4');
    onOpen.mockClear();

    act(() => nav.current!('/messenger?room=7'));
    expect(onOpen).toHaveBeenLastCalledWith(7);

    // Повтор той же ссылки (второй клик по уведомлению) снова срабатывает:
    // параметр был потреблён, поэтому это новая смена адреса.
    onOpen.mockClear();
    act(() => nav.current!('/messenger?room=7'));
    expect(onOpen).toHaveBeenCalledWith(7);
  });
});
