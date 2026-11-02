/**
 * «Открыть на доске» на странице задачи `/tasks/:id` (этап S6, решение F-02):
 * туда, где задача видна человеку. Участнику — личная доска с окном карточки,
 * как ссылки уведомлений и профиля; остальным — доска отдела задачи (основного
 * или отдела-участника), если она есть среди доступных досок, иначе доска
 * проекта задач, иначе личная. Окно карточки открывается на любой из них:
 * оно ищет задачу, а не место на доске.
 */
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { SquareKanban } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useActiveProfile } from '@/hooks/useActiveProfile';

import { participates, taskBoardUrl, type TaskRefs } from './boardRoutes';
import { useBoardsList } from './hooks/useBoard';

export function OpenOnBoardButton({ task }: { task: TaskRefs }) {
  const { t } = useTranslation();
  const { activeProfile } = useActiveProfile();
  const { data: boards, isPending } = useBoardsList();
  const id = activeProfile ? Number(activeProfile.id) : NaN;
  const userId = Number.isFinite(id) ? id : null;
  const label = <><SquareKanban className="h-4 w-4" />{t('tasks.board.openOnBoard')}</>;
  // Неучастнику доска выбирается по списку доступных досок: пока он не
  // пришёл, ссылка увела бы на личную доску вместо доски отдела.
  if (isPending && !(userId !== null && participates(task, userId))) {
    return <Button size="sm" variant="outline" className="gap-1.5" disabled>{label}</Button>;
  }
  return (
    <Button asChild size="sm" variant="outline" className="gap-1.5">
      <Link to={taskBoardUrl(task, userId, boards)}>{label}</Link>
    </Button>
  );
}
