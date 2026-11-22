/**
 * `/tasks/list` — вид «Таблица» раздела «Задачи» (этап S6, решение F-01):
 * реестр с фильтрами по отделам, исполнителям и подрядчикам — у
 * администратора задач. У остальных «Мои задачи» и «Задачи отдела» — доски,
 * поэтому старые ссылки на таблицу ведут на последнюю открытую доску вместе с
 * параметрами адреса (`?card=` открывает окно карточки поверх неё).
 */
import { Loader2 } from 'lucide-react';
import { Navigate, useLocation } from 'react-router-dom';

import { usePermissions } from '@/hooks/usePermissions';
import HRTasks from '@/pages/hr/HRTasks';

import { lastBoardUrl } from './boardRoutes';

export default function TasksTablePage() {
  const permissions = usePermissions();
  const location = useLocation();
  // Пока права не пришли, уводить рано: администратор ушёл бы с таблицы.
  if (permissions.isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!permissions.atLeast('tasks', 'admin')) {
    return <Navigate replace to={`${lastBoardUrl()}${location.search}`} />;
  }
  return <HRTasks />;
}
