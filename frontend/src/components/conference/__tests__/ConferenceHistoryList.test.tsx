/**
 * Полная история встреч во вкладке раздела (волна 1 доработок, п.5):
 * постраничка, поиск с задержкой 400 мс, и — главное — перемонтирование
 * вкладки не откатывает страницу задержкой поиска.
 *
 * Часы — чистые фейковые (`vi.useFakeTimers()` без `shouldAdvanceTime`):
 * время идёт только через `advanceTimersByTimeAsync`. С `shouldAdvanceTime`
 * фейковые часы шли бы вместе с настоящими, и под нагрузкой 400 мс задержки
 * могли истечь ещё до клика «Вперёд» — тогда проверка отката проходила бы
 * вхолостую. Поэтому здесь нет `findBy*`/`waitFor` (их опрос на фейковых
 * часах не идёт) — ответы react-query доводит `flush()` без сдвига времени.
 */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

const listSessions = vi.hoisted(() => vi.fn());
vi.mock('@/api/conference', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/conference')>()),
  listSessions: (params: unknown) => listSessions(params),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { ConferenceHistoryList } from '../ConferenceHistoryList';

const session = (id: number, title: string) => ({
  id, room_id: `room-${id}`, title, created_by_id: 1, created_by_name: 'Иванов',
  started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T11:00:00Z', duration_sec: 3600,
  peak_participants: 3, recording_state: 'ready', transcript_state: 'ready',
  expires_at: '2026-12-15T10:00:00Z', participant_count: 3, has_recording: true,
});

type Params = { page: number; limit: number; q?: string; mine: boolean };
const calls = (): Params[] => listSessions.mock.calls.map(([params]) => params as Params);

beforeEach(() => {
  vi.useFakeTimers();
  listSessions.mockReset().mockResolvedValue({
    items: [session(1, 'Планёрка'), session(2, 'Разбор смет')],
    pages: 2, total: 30, recorded_total: 3, page: 1, limit: 25,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const renderList = (enabled = true) => renderWithProviders(<ConferenceHistoryList enabled={enabled} />);

/**
 * Доводит ответы запросов и перерисовки, НЕ сдвигая часы: срабатывают только
 * таймеры с нулевой задержкой (уведомления react-query) и микрозадачи, а
 * 400-миллисекундная задержка поиска остаётся на месте.
 */
const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  }
};

describe('ConferenceHistoryList', () => {
  it('показывает встречи и листает вперёд', async () => {
    renderList();
    await flush();
    expect(screen.getByText('Планёрка')).toBeInTheDocument();
    expect(screen.getByText('Разбор смет')).toBeInTheDocument();
    expect(calls()[0]).toMatchObject({ page: 1, limit: 25 });

    fireEvent.click(screen.getByRole('button', { name: /Вперёд/ }));
    await flush();
    expect(calls().at(-1)).toMatchObject({ page: 2 });
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('не откатывает страницу задержкой поиска при монтировании', async () => {
    renderList();
    await flush();
    // Клик — в первые 400 мс после монтирования: часы с рендера не сдвигались.
    fireEvent.click(screen.getByRole('button', { name: /Вперёд/ }));
    await flush();
    expect(calls().at(-1)).toMatchObject({ page: 2 });
    expect(screen.getByText('2 / 2')).toBeInTheDocument();

    // Срок задержки поиска, поставленной при монтировании, истёк.
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await flush();
    // Страница 1 закэширована (staleTime: Infinity), поэтому откат виден по
    // счётчику страниц, а не по новому запросу.
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    const afterSecond = calls().slice(calls().findIndex((p) => p.page === 2));
    expect(afterSecond.some((p) => p.page === 1)).toBe(false);

    // Пробел в конце строки поиска тоже не сбрасывает страницу.
    const before = listSessions.mock.calls.length;
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' ' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await flush();
    expect(listSessions.mock.calls.length).toBe(before);
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('ищет на сервере с задержкой 400 мс', async () => {
    renderList();
    await flush();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'план' } });

    await act(async () => { await vi.advanceTimersByTimeAsync(399); });
    await flush();
    expect(calls().some((p) => p.q)).toBe(false);

    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await flush();
    expect(calls().at(-1)).toMatchObject({ q: 'план', page: 1 });
  });

  it('при enabled=false ничего не грузит', async () => {
    renderList(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    await flush();
    expect(listSessions).not.toHaveBeenCalled();
  });
});
