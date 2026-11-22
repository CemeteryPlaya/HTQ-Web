/**
 * Кнопки доски в её шапке (этап S5): включённые автоматизации вида
 * `board_button`. Над колонкой — только карточки, которые нажавший вправе
 * вести (остальные пропускаются, итог — в уведомлении); действия доски —
 * тому, кто создаёт задачи на ней (иначе 403 с текстом сервера).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { reportApiError } from '@/lib/apiError';

import { invalidateTaskLists } from '../card/hooks';
import type { SharedBoardKey } from '../types';
import { automationApi } from './api';
import { useBoardAutomations } from './hooks';
import { AutomationIcon } from './icons';
import type { Automation, BoardButtonResult } from './types';

const K = 'tasks.automation.boardButtons';

export function BoardButtonsBar({ boardKey }: { boardKey: SharedBoardKey }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: automations = [] } = useBoardAutomations(boardKey);
  const buttons = automations.filter((item) => item.kind === 'board_button' && item.enabled);

  const press = useMutation({
    mutationFn: (button: Automation) => automationApi.pressBoard(boardKey, button.id),
    onSuccess: (result: BoardButtonResult, button) => {
      invalidateTaskLists(queryClient);
      if (!button.trigger.cards) {
        toast.success(t(`${K}.done`, { name: button.name }));
      } else if (result.cards === 0 && result.skipped === 0) {
        toast.info(t(`${K}.noCards`, { name: button.name }));
      } else {
        toast.success(t(`${K}.result`, { name: button.name, done: result.done, cards: result.cards }));
        if (result.skipped > 0) toast.info(t(`${K}.skipped`, { count: result.skipped }));
      }
    },
    onError: (error) => reportApiError(error, t(`${K}.failed`)),
  });

  if (buttons.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t(`${K}.label`)}>
      {buttons.map((button) => (
        <Button key={button.id} variant="ghost" size="sm" disabled={press.isPending}
          className="gap-1.5 hover:bg-black/10 dark:hover:bg-white/10" onClick={() => press.mutate(button)}>
          <AutomationIcon name={button.icon} />
          {button.name}
        </Button>
      ))}
    </div>
  );
}
