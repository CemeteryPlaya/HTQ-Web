import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import { useActiveProfile } from '@/hooks/useActiveProfile';
import { flushPendingPageView, trackPageView } from '@/lib/pageViews/pageViews';

/**
 * Шаблон открытой страницы — на сервер (волна 6, п.4; спека §2.4 п.2).
 * Ничего не рисует. Стоит в `App.tsx` внутри `AppShellGate`: на страницах
 * без оболочки (`/s/f/<token>`) его нет вовсе.
 */
export const PageViewTracker = () => {
  const { pathname } = useLocation();
  // Наблюдатель кэша ['profile'] без своего запроса profile/me: перерисовку
  // даёт запрос RequireAuth, когда токен появился (спека §2.4 п.2).
  const { isLoggedIn } = useActiveProfile({ enabled: false });
  useEffect(() => {
    trackPageView(pathname);
  }, [pathname]);
  useEffect(() => {
    if (isLoggedIn) flushPendingPageView();
  }, [isLoggedIn]);
  return null;
};
