/**
 * `/email?id=<id>` открывает письмо, даже если список приходит позже (H-16,
 * глубокая ссылка письма): выбор не сбрасывается при монтировании.
 */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSelectedMessage } from '../useSelectedMessage';

type Props = { urlId: string | null; ctx: string };

function setup(initial: Props) {
  return renderHook(({ urlId, ctx }: Props) => useSelectedMessage(urlId, ctx), {
    initialProps: initial,
    reactStrictMode: true,
  });
}

describe('useSelectedMessage', () => {
  it('id из адреса переживает монтирование', () => {
    const { result } = setup({ urlId: 'msg-1', ctx: 'all|inbox' });
    expect(result.current[0]).toBe('msg-1');
  });

  it('смена ящика или папки сбрасывает выбор', () => {
    const { result, rerender } = setup({ urlId: 'msg-1', ctx: 'all|inbox' });
    rerender({ urlId: 'msg-1', ctx: 'all|sent' });
    expect(result.current[0]).toBeNull();
  });

  it('новая ссылка на уже открытой странице открывает письмо', () => {
    const { result, rerender } = setup({ urlId: null, ctx: 'all|inbox' });
    expect(result.current[0]).toBeNull();
    rerender({ urlId: 'msg-2', ctx: 'all|inbox' });
    expect(result.current[0]).toBe('msg-2');
  });

  it('ручной выбор работает и не перебивается тем же id в адресе', () => {
    const { result, rerender } = setup({ urlId: 'msg-1', ctx: 'all|inbox' });
    act(() => result.current[1]('msg-3'));
    expect(result.current[0]).toBe('msg-3');
    // Страница записала выбор в адрес — эхо не меняет состояние.
    rerender({ urlId: 'msg-3', ctx: 'all|inbox' });
    expect(result.current[0]).toBe('msg-3');
    act(() => result.current[1](null));
    rerender({ urlId: null, ctx: 'all|inbox' });
    expect(result.current[0]).toBeNull();
  });
});
