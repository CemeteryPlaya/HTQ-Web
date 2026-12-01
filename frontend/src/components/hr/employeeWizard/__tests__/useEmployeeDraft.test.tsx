/**
 * Автосохранение черновика нового сотрудника (волна 3, спека §2.5 п.5,
 * AC-11, AC-18): задержка 1 с, не больше одного PUT в полёте, заморозка
 * `settle()` / `resume()`, без сессии и при `unavailable` — ни одного PUT.
 */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('@/api/hr', () => ({ saveEmployeeDraft: api.save }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { useEmployeeDraft, type DraftSession } from '../useEmployeeDraft';

const body = { step: 2, data: { form: { last_name: 'Иванов' } as never } };

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

const READY: DraftSession = { kind: 'ready', initial: null };

const setup = (session: DraftSession | undefined) =>
  renderHook(() => useEmployeeDraft({ session, open: true, snapshot: () => body }), { wrapper });

const deferred = () => {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

beforeEach(() => {
  // Без shouldAdvanceTime: граница 999/1000 мс должна быть точной.
  vi.useFakeTimers();
  api.save.mockReset();
  api.save.mockResolvedValue({ draft: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useEmployeeDraft', () => {
  it('правка → через 999 мс saveEmployeeDraft не вызван, через 1000 мс — один вызов; две правки с интервалом 500 мс — один вызов через 1 с после второй', async () => {
    const { result } = setup(READY);
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(api.save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save.mock.calls[0][0]).toEqual(body);

    api.save.mockClear();
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(500));
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(api.save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('settle() гасит таймер на взводе; resume() и новая правка — PUT через 1 с', async () => {
    const { result } = setup(READY);
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(300));
    await act(() => result.current.settle());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.save).not.toHaveBeenCalled();
    // Заморожено: правки не пишутся.
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.save).not.toHaveBeenCalled();

    act(() => result.current.resume());
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(api.save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('правка во время заморозки помечается: после resume() она пишется без новой правки (ошибка создания)', async () => {
    const { result } = setup(READY);
    await act(() => result.current.settle());
    // Заморожено: PUT не уходит, но правка запоминается.
    act(() => result.current.markDirty());
    expect(result.current.dirty).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.save).not.toHaveBeenCalled();

    act(() => result.current.resume());
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(api.save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(result.current.dirty).toBe(false);
  });

  it('правка во время заморозки: закрытие после resume() пишет её сразу', async () => {
    const { result } = setup(READY);
    await act(() => result.current.settle());
    act(() => result.current.markDirty());
    act(() => result.current.resume());
    await act(() => result.current.flushDirty());
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('resume() без правок — PUT не уходит', async () => {
    const { result } = setup(READY);
    await act(() => result.current.settle());
    act(() => result.current.resume());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.save).not.toHaveBeenCalled();
  });

  it('правка во время PUT — следующий после завершения', async () => {
    const first = deferred();
    api.save.mockImplementationOnce(() => first.promise);
    const { result } = setup(READY);
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(api.save).toHaveBeenCalledTimes(1);

    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(api.save).toHaveBeenCalledTimes(1);

    await act(async () => { first.resolve({ draft: null }); await vi.advanceTimersByTimeAsync(0); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(result.current.onServer).toBe(true);
  });

  it('закрытие посреди PUT: правка → «Свернуть» → после завершения уходит второй PUT с последней правкой', async () => {
    const first = deferred();
    api.save.mockImplementationOnce(() => first.promise);
    let current = { step: 2, data: { form: { last_name: 'v1' } as never } };
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useEmployeeDraft({ session: READY, open, snapshot: () => current }),
      { wrapper, initialProps: { open: true } },
    );
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(api.save).toHaveBeenCalledTimes(1);

    current = { step: 2, data: { form: { last_name: 'v2' } as never } };
    act(() => result.current.markDirty());
    // «Свернуть»: PUT в полёте — сохранение ставится следующим (промис не ждём).
    act(() => { void result.current.flushDirty(); });
    rerender({ open: false });
    // После закрытия форма сброшена — уйти должно то, что было на момент закрытия.
    current = { step: 1, data: { form: { last_name: '' } as never } };

    await act(async () => { first.resolve({ draft: null }); await vi.advanceTimersByTimeAsync(0); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(api.save.mock.calls[1][0]).toEqual({ step: 2, data: { form: { last_name: 'v2' } } });
  });

  it('повторное открытие посреди PUT: правка новой сессии уходит после завершения старого PUT', async () => {
    const first = deferred();
    api.save.mockImplementationOnce(() => first.promise);
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useEmployeeDraft({ session: READY, open, snapshot: () => body }),
      { wrapper, initialProps: { open: true } },
    );
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(api.save).toHaveBeenCalledTimes(1);

    rerender({ open: false });
    rerender({ open: true });
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(api.save).toHaveBeenCalledTimes(1);

    await act(async () => { first.resolve({ draft: null }); await vi.advanceTimersByTimeAsync(0); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(result.current.onServer).toBe(true);
    expect(result.current.dirty).toBe(false);
  });

  it('очередь, которую нельзя отправить, выбрасывается: после переоткрытия с unavailable старое тело в новую сессию не уходит', async () => {
    const first = deferred();
    api.save.mockImplementationOnce(() => first.promise);
    let current = { step: 2, data: { form: { last_name: 'old' } as never } };
    const { result, rerender } = renderHook(
      ({ open, session }: { open: boolean; session: DraftSession }) =>
        useEmployeeDraft({ session, open, snapshot: () => current }),
      { wrapper, initialProps: { open: true, session: READY } },
    );
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(api.save).toHaveBeenCalledTimes(1);

    // Правка во время PUT встаёт в очередь, окно закрывают.
    current = { step: 2, data: { form: { last_name: 'stale' } as never } };
    act(() => result.current.markDirty());
    act(() => { void result.current.flushDirty(); });
    rerender({ open: false, session: READY });
    // Переоткрытие, когда черновик недоступен, — запись запрещена.
    rerender({ open: true, session: { kind: 'unavailable' } });
    await act(async () => { first.resolve({ draft: null }); await vi.advanceTimersByTimeAsync(0); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.save).toHaveBeenCalledTimes(1);

    // Следующая сессия с черновиком: её правка уходит одна, старого тела нет.
    rerender({ open: false, session: { kind: 'unavailable' } });
    rerender({ open: true, session: READY });
    current = { step: 3, data: { form: { last_name: 'fresh' } as never } };
    act(() => result.current.markDirty());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(api.save.mock.calls[1][0]).toEqual({ step: 3, data: { form: { last_name: 'fresh' } } });
  });

  it('смена шага: PUT сразу, если есть правки или черновик на сервере; иначе — нет', async () => {
    const { result } = setup(READY);
    await act(() => result.current.flushNow(3));
    expect(api.save).not.toHaveBeenCalled();
    act(() => result.current.markDirty());
    await act(() => result.current.flushNow(3));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save.mock.calls[0][0]).toEqual({ ...body, step: 3 });
    // Таймер задержки погашен — второго PUT нет.
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.save).toHaveBeenCalledTimes(1);
    // Черновик уже на сервере: шаг запоминается и без правок.
    await act(() => result.current.flushNow(4));
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(api.save.mock.calls[1][0]).toEqual({ ...body, step: 4 });
  });

  it('без session и при unavailable — ни одного PUT', async () => {
    for (const session of [undefined, { kind: 'unavailable' } as DraftSession]) {
      const { result, unmount } = setup(session);
      act(() => result.current.markDirty());
      await act(() => vi.advanceTimersByTimeAsync(2000));
      await act(() => result.current.flushNow(3));
      await act(() => result.current.flushDirty());
      unmount();
    }
    expect(api.save).not.toHaveBeenCalled();
  });
});
