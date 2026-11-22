/**
 * Глубокая ссылка на чат: `/messenger?room=<id>` (H-16).
 *
 * Её строят колокольчик (`notificationTargetUrl` для `target_type=chat`) и
 * клик по desktop-уведомлению о сообщении. Страница мессенджера держит
 * открытую комнату в своём состоянии, а не в URL, поэтому параметр
 * ПОТРЕБЛЯЕТСЯ: прочитали → открыли комнату → убрали `room` из адреса
 * (replace, без лишней записи в истории). Так повторный переход на ту же
 * ссылку, когда человек уже ушёл в другой чат, снова срабатывает — параметр
 * появляется заново, а не «уже стоит».
 */
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

/** Адрес чата для переходов из уведомлений. */
export function messengerRoomPath(roomId: number | string): string {
  return `/messenger?room=${encodeURIComponent(String(roomId))}`;
}

/** id комнаты из параметра или `null`, если параметр не целое положительное. */
export function parseRoomParam(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const id = Number(raw.trim());
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Открыть комнату из `?room=` — при монтировании и при каждой смене
 * параметра, пока страница уже открыта (переход из колокольчика или
 * уведомления ОС на `/messenger` не перемонтирует страницу).
 */
export function useRoomDeepLink(onOpen: (roomId: number) => void): void {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get('room');
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useEffect(() => {
    if (raw === null) return;
    const id = parseRoomParam(raw);
    if (id !== null) onOpenRef.current(id);
    // Мусорный параметр тоже убираем: иначе он висел бы в адресе навсегда.
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('room');
        return next;
      },
      { replace: true },
    );
  }, [raw, setSearchParams]);
}
