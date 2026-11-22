/**
 * Подраздел «Обзор» — стартовая страница раздела «Тендеры» (T0.4; ревью
 * 22.11, H-22): что ждёт пользователя и статусы заявок и тендеров по его
 * правам (`GET overview`), каждое число — ссылка на реестр с тем же отбором.
 *
 * Первый пункт меню (`order: 5`), поэтому вход в `/tender` ведёт сюда
 * (индекс раздела — первый видимый пункт, `TenderLayout`).
 */
import { lazy } from 'react';
import { LayoutGrid } from 'lucide-react';

import type { TenderModule } from '../modules';

export const tenderModule: TenderModule = {
  key: 'overview',
  order: 5,
  menu: {
    labelKey: 'tender.overview.title',
    labelFallback: 'Обзор',
    path: 'overview',
    icon: LayoutGrid,
  },
  visible: (permissions) => permissions.atLeast('tender', 'read'),
  routes: [{ path: 'overview', element: lazy(() => import('./OverviewPage')) }],
};
