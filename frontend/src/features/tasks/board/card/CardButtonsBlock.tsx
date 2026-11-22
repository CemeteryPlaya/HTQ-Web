/**
 * Кнопки автоматизации на карточке (этап S5, как «Кнопки» Butler в Trello):
 * кнопки домашних досок задачи из `home_boards[].buttons` — сервер отдаёт их
 * только тому, кто вправе вести задачу. Недоступная (условия кнопки сейчас не
 * сошлись) неактивна, причина — в подсказке. Ошибка нажатия — текст сервера
 * этого запуска (409/422).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { reportApiError } from '@/lib/apiError';
import type { Task } from '@/types/tasks';

import { automationApi } from '../automation/api';
import { AutomationIcon } from '../automation/icons';
import { CardButton } from './CardButton';
import { invalidateCard } from './hooks';

const K = 'tasks.automation.cardButtons';

export function CardButtonsBlock({ task }: { task: Task }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const boards = (task.home_boards ?? []).filter((board) => (board.buttons ?? []).length > 0);
  const press = useMutation({
    mutationFn: (button: { id: number; name: string }) => automationApi.pressCard(task.id, button.id),
    onSuccess: (_result, button) => {
      invalidateCard(queryClient, task.id);
      toast.success(t(`${K}.done`, { name: button.name }));
    },
    onError: (error) => {
      invalidateCard(queryClient, task.id);
      reportApiError(error, t(`${K}.failed`));
    },
  });

  if (boards.length === 0) return null;
  return (
    <div className="space-y-1.5" role="group" aria-label={t(`${K}.label`)}>
      {boards.map((board) => (
        <div key={`${board.kind}:${board.id}`} className="flex flex-wrap items-center gap-2">
          {boards.length > 1 && <span className="text-xs text-muted-foreground">{board.title}:</span>}
          {(board.buttons ?? []).map((button) => {
            const unavailable = button.available === false;
            return (
              <CardButton key={button.id} disabled={unavailable || press.isPending}
                title={unavailable ? button.reason ?? t(`${K}.unavailable`) : undefined}
                onClick={() => press.mutate(button)}>
                <AutomationIcon name={button.icon} className="mr-1.5 h-4 w-4" />{button.name}
              </CardButton>
            );
          })}
        </div>
      ))}
    </div>
  );
}
