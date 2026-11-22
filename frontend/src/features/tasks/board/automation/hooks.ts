/**
 * Запросы автоматизации доски: список (все виды одним запросом — его же
 * читает шапка доски для кнопок) и правки администратора.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { reportApiError } from '@/lib/apiError';

import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import type { Automation, AutomationDraft, AutomationPatch } from './types';

export function useBoardAutomations(key: SharedBoardKey | null) {
  return useQuery({
    queryKey: key ? automationKeys.board(key) : ['tasks', 'automation', 'none'],
    queryFn: () => automationApi.list(key as SharedBoardKey),
    enabled: key !== null,
  });
}

export function useAutomationActions(key: SharedBoardKey) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: automationKeys.board(key) });
  const failed = (fallback: string) => (error: unknown) => reportApiError(error, fallback);

  const update = useMutation({
    mutationFn: ({ id, ...patch }: AutomationPatch & { id: number }) => automationApi.update(id, patch),
    onSuccess: () => { void refresh(); },
    onError: (error) => reportApiError(error, t('tasks.automation.errors.save')),
  });
  const remove = useMutation({
    mutationFn: (id: number) => automationApi.remove(id),
    onSuccess: () => { void refresh(); },
    onError: failed(t('tasks.automation.errors.delete')),
  });
  const copy = useMutation({
    mutationFn: (id: number) => automationApi.copy(id),
    onSuccess: () => { void refresh(); },
    onError: failed(t('tasks.automation.errors.copy')),
  });
  return { update, remove, copy, refresh };
}

/** Сохранение из конструктора: ошибку 422 показывает сам конструктор у шага,
 * поэтому здесь тоста нет. */
export function useSaveAutomation(key: SharedBoardKey) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, draft }: { id: number | null; draft: AutomationDraft }): Promise<Automation> => {
      if (id === null) return automationApi.create(key, draft);
      // Вид не меняется: правка присылает всё остальное.
      return automationApi.update(id, {
        name: draft.name, icon: draft.icon, trigger: draft.trigger, conditions: draft.conditions,
        actions: draft.actions, enabled: draft.enabled,
      });
    },
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: automationKeys.board(key) }); },
  });
}
