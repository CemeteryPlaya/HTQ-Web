/**
 * «Рекомендации» (этап S5b, решение L-04): личные, как в Trello, — кнопки
 * на карточке из МОИХ повторяющихся ручных действий на этой доске за 30 дней
 * (от 10 повторов, не больше трёх). «Добавить» заводит кнопку на карточке —
 * только у администратора доски; «Скрыть» запоминается за мной и доской.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { EyeOff, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { reportApiError } from '@/lib/apiError';

import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import { AutomationIcon } from './icons';
import { useAutomationRefs } from './refs';
import { stepText } from './render';
import type { Suggestion } from './types';

const K = 'tasks.automation.suggestions';

export function AutomationSuggestions({ boardKey }: { boardKey: SharedBoardKey }) {
  const { t, i18n } = useTranslation();
  const refs = useAutomationRefs();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: automationKeys.suggestions(boardKey),
    queryFn: () => automationApi.suggestions(boardKey),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: automationKeys.suggestions(boardKey) });
    void queryClient.invalidateQueries({ queryKey: automationKeys.board(boardKey) });
  };
  const add = useMutation({
    mutationFn: (suggestion: Suggestion) => automationApi.create(boardKey, {
      kind: 'card_button', name: suggestion.name, icon: suggestion.icon, trigger: { type: 'card_button' },
      conditions: [], actions: suggestion.actions, enabled: true,
    }),
    onSuccess: (_created, suggestion) => {
      refresh();
      toast.success(t(`${K}.added`, { name: suggestion.name }));
    },
    onError: (error) => reportApiError(error, t(`${K}.addFailed`)),
  });
  const dismiss = useMutation({
    mutationFn: (suggestion: Suggestion) => automationApi.dismissSuggestion(boardKey, suggestion.key),
    onSuccess: refresh,
    onError: (error) => reportApiError(error, t(`${K}.dismissFailed`)),
  });

  if (isLoading) return <Skeleton className="h-32 w-full" />;
  const items = data?.items ?? [];
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t(`${K}.about`)}</p>
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t(`${K}.empty`)}
        </p>
      ) : (
        <ul className="space-y-2" aria-label={t(`${K}.title`)}>
          {items.map((item) => (
            <li key={item.key} className="flex flex-wrap items-start gap-3 rounded-lg border bg-card p-3">
              <span className="mt-0.5 rounded bg-muted p-1.5 text-muted-foreground">
                <AutomationIcon name={item.icon} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{item.name}</div>
                <p className="text-sm text-muted-foreground">
                  {item.actions.map((step) => stepText(t, refs, 'action', step)).join('; ')}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(`${K}.stats`, {
                    count: item.count,
                    date: new Date(item.last_at).toLocaleDateString(i18n.language),
                  })}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {data?.can_add && (
                  <Button size="sm" className="gap-1" disabled={add.isPending} onClick={() => add.mutate(item)}>
                    <Plus className="h-4 w-4" />{t(`${K}.add`)}
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="gap-1" disabled={dismiss.isPending}
                  onClick={() => dismiss.mutate(item)}>
                  <EyeOff className="h-4 w-4" />{t(`${K}.dismiss`)}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!data?.can_add && items.length > 0 && <p className="text-xs text-muted-foreground">{t(`${K}.adviceOnly`)}</p>}
    </div>
  );
}
