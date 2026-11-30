/**
 * Общее окно создания задачи (ревью 30.11, п.11): его открывают Ctrl+K в шапке
 * и кнопка «+ Общая задача» на доске — окно одно, в `Header`.
 *
 * Модульное хранилище на `useSyncExternalStore`, без новых зависимостей.
 * Контракт снимка: `snapshot` заменяют новым объектом ТОЛЬКО `openCreateTask`
 * и `closeCreateTask`, затем будят подписчиков; `getCreateTaskSnapshot`
 * отдаёт его как есть. Собирай его заново на каждый вызов — и
 * `useSyncExternalStore` увидел бы «изменение» на каждом рендере.
 * `closeCreateTask` при закрытом окне ничего не меняет: `Header` зовёт его на
 * каждой смене адреса.
 */
import { useSyncExternalStore } from 'react';

export interface CreateTaskDefaults {
  department?: number;
  project?: number;
}

export interface CreateTaskSnapshot {
  open: boolean;
  defaults: CreateTaskDefaults;
}

let snapshot: CreateTaskSnapshot = { open: false, defaults: {} };
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Открыть окно; подстановки доски — отдел или проект. */
export function openCreateTask(defaults: CreateTaskDefaults = {}): void {
  snapshot = { open: true, defaults: { ...defaults } };
  emit();
}

/** Закрыть окно; подстановки сбрасываются. Закрытое — не трогается. */
export function closeCreateTask(): void {
  if (!snapshot.open) return;
  snapshot = { open: false, defaults: {} };
  emit();
}

/** Текущее состояние вне React (обработчик клавиш шапки). */
export function getCreateTaskSnapshot(): CreateTaskSnapshot {
  return snapshot;
}

export function useCreateTaskDialog(): CreateTaskSnapshot {
  return useSyncExternalStore(subscribe, getCreateTaskSnapshot);
}
