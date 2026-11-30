import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

import { isBareAppPath } from '@/app/routing/bareRoutes';

/**
 * Ворота оболочки приложения: на страницах без оболочки (`bareRoutes.ts`)
 * дети не рендерятся. Стоят внутри роутера, поэтому переход со страницы
 * ссылки на `/login` и дальше возвращает оболочку без перезагрузки.
 */
export function AppShellGate({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  if (isBareAppPath(pathname)) return null;
  return <>{children}</>;
}

export default AppShellGate;
