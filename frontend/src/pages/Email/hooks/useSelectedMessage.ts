/**
 * Выбранное письмо страницы почты и его связь с `?id=` в адресе.
 *
 * Раньше выбор сбрасывался эффектом «сменились ящик или папка» — а он
 * срабатывает и при монтировании, поэтому глубокая ссылка `/email?id=<id>`
 * (колокольчик, поиск) открывала пустую страницу: id стирался раньше, чем
 * приходил список. Здесь сброс — только на НАСТОЯЩУЮ смену контекста, а
 * `?id=` из адреса подхватывается и при монтировании, и позже, если страница
 * уже открыта (переход по ссылке её не перемонтирует). Письмо грузится по id
 * само, поэтому ждать список не нужно.
 */
import { useEffect, useRef, useState } from 'react';

export function useSelectedMessage(urlId: string | null, contextKey: string) {
  const [selectedId, setSelectedId] = useState<string | null>(urlId);

  useEffect(() => {
    if (urlId) setSelectedId((prev) => (prev === urlId ? prev : urlId));
  }, [urlId]);

  // Ключ контекста запоминается при первом рендере: монтирование (и двойной
  // прогон эффектов StrictMode) сменой не считается.
  const contextRef = useRef(contextKey);
  useEffect(() => {
    if (contextRef.current === contextKey) return;
    contextRef.current = contextKey;
    setSelectedId(null);
  }, [contextKey]);

  return [selectedId, setSelectedId] as const;
}
