/**
 * `/conference/history` — бывшая страница истории встреч. Полная история
 * (поиск, «Все / Мои», постраничка) живёт во вкладке «История» раздела
 * `/conference?tab=history` (`components/conference/ConferenceHistoryList`),
 * поэтому старый адрес только переадресует туда. Карточка встречи остаётся
 * на `/conference/history/:sessionId`.
 *
 * `export default` обязателен: модуль грузит `React.lazy` в
 * `app/routing/lazyPages.ts`.
 */
import { Navigate } from 'react-router-dom';

export default function ConferenceHistory() {
  return <Navigate to="/conference?tab=history" replace />;
}
