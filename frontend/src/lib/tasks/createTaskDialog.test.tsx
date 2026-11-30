/**
 * Хранилище общего окна создания задачи (ревью 30.11, п.11; спека волны 1
 * §2.6 п.1, AC-1, AC-1а). Снимок заменяют только `openCreateTask` и
 * `closeCreateTask`: собери его хук заново на каждый вызов — и
 * `useSyncExternalStore` ушёл бы в бесконечный перерендер.
 */
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  closeCreateTask, getCreateTaskSnapshot, openCreateTask, useCreateTaskDialog,
} from './createTaskDialog';

afterEach(() => {
  closeCreateTask();
  vi.restoreAllMocks();
});

describe('createTaskDialog', () => {
  it('openCreateTask и closeCreateTask меняют снимок', () => {
    let seen: ReturnType<typeof useCreateTaskDialog> | null = null;
    function Probe() {
      seen = useCreateTaskDialog();
      return null;
    }
    render(<Probe />);
    expect(seen).toEqual({ open: false, defaults: {} });

    act(() => openCreateTask({ department: 5 }));
    expect(seen).toEqual({ open: true, defaults: { department: 5 } });
    expect(getCreateTaskSnapshot()).toEqual({ open: true, defaults: { department: 5 } });

    act(() => closeCreateTask());
    expect(seen).toEqual({ open: false, defaults: {} });
  });

  it('снимок стабилен и не будит лишний раз', () => {
    const consoleError = vi.spyOn(console, 'error');
    expect(getCreateTaskSnapshot()).toBe(getCreateTaskSnapshot());

    let renders = 0;
    function Counter() {
      useCreateTaskDialog();
      renders += 1;
      return null;
    }
    render(<Counter />);
    expect(renders).toBe(1);

    act(() => openCreateTask());
    expect(renders).toBe(2);
    expect(getCreateTaskSnapshot()).toBe(getCreateTaskSnapshot());

    act(() => closeCreateTask());
    expect(renders).toBe(3);
    // Повторное закрытие уже закрытого окна снимок не меняет и не будит.
    const closed = getCreateTaskSnapshot();
    act(() => closeCreateTask());
    expect(renders).toBe(3);
    expect(getCreateTaskSnapshot()).toBe(closed);

    expect(consoleError).not.toHaveBeenCalled();
  });
});
