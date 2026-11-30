/**
 * `/conference/history` больше не страница, а переадресация на вкладку
 * «История» раздела (волна 1 доработок, п.5). Проверяется по НАСТОЯЩЕЙ
 * таблице маршрутов: ломается здесь прежде всего порядок записей
 * (статический `/conference/history` перед параметрическим `:sessionId`) и
 * `export default` модуля, который грузит `React.lazy`.
 *
 * Прежние проверки вкладок «Сегодня / Идут сейчас» переехали в
 * `pages/__tests__/ConferencePageTabs.test.tsx` вместе с самими вкладками.
 */
import { Suspense } from 'react';
import { screen } from '@testing-library/react';
import { Route, Routes, useLocation, useParams } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { protectedRoutes } from '@/app/routing/routeDefinitions';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('@/pages/ConferencePage', () => ({ default: () => <div>Раздел конференций</div> }));
vi.mock('@/pages/conference/ConferenceSessionDetail', () => ({
  default: function SessionDetailStub() {
    const { sessionId } = useParams();
    return <div>Карточка встречи {sessionId}</div>;
  },
}));

let location: ReturnType<typeof useLocation>;
function LocationProbe() {
  location = useLocation();
  return null;
}

/**
 * Страницы маршрутов грузит `React.lazy`: первый тест файла платит за импорт
 * модулей, и в полном прогоне vitest под нагрузкой это заходит за секунду
 * штатного ожидания `findBy*` (замечено 30.11 — 700 мс в зелёном прогоне и
 * падение по таймауту в другом). Запас — только на загрузку модуля, а не на
 * логику: переадресация синхронна.
 */
const LAZY_ROUTE_TIMEOUT = { timeout: 5000 };

const conferenceRoutes = protectedRoutes.filter((r) => r.path.startsWith('/conference'));

const renderAt = (route: string) => renderWithProviders(
  <>
    <Suspense fallback={null}>
      <Routes>
        {conferenceRoutes.map(({ path, component: Page }) => (
          <Route key={path} path={path} element={<Page />} />
        ))}
      </Routes>
    </Suspense>
    <LocationProbe />
  </>,
  { route },
);

describe('/conference/history', () => {
  it('/conference/history ведёт на вкладку истории', async () => {
    renderAt('/conference/history');
    expect(await screen.findByText('Раздел конференций', undefined, LAZY_ROUTE_TIMEOUT)).toBeInTheDocument();
    expect(location.pathname).toBe('/conference');
    expect(location.search).toBe('?tab=history');
  });

  it('/conference/history/7 по-прежнему открывает карточку встречи', async () => {
    renderAt('/conference/history/7');
    expect(await screen.findByText('Карточка встречи 7', undefined, LAZY_ROUTE_TIMEOUT)).toBeInTheDocument();
    expect(location.pathname).toBe('/conference/history/7');
  });
});
