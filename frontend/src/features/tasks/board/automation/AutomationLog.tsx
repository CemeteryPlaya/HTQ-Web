/**
 * Журнал запусков доски (этап S5b, спецификация логики §13): новые сверху,
 * «только проблемы» (сбои, запреты, упоры в пределы, пропущенные расписания)
 * и отбор по автоматизации, страницами по курсору `next_before`. Видит его
 * администратор доски — остальным сервер отвечает 403, и раздел объясняет это
 * сразу, не спрашивая.
 */
import { useState } from 'react';
import { type InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

import { boardUrl } from '../boardRoutes';
import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import { useAutomationRefs } from './refs';
import { columnTitle } from './render';
import type { Automation, AutomationRun, RunsPage } from './types';

const K = 'tasks.automation.log';
const ALL = '__all';

const TONE: Record<string, string> = {
  ok: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  blocked: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  limited: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  changed: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
};

function moment(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Чем запуск закончился — одной строкой по `details`. */
function useRunDetails() {
  const { t, i18n } = useTranslation();
  const refs = useAutomationRefs();
  return (run: AutomationRun): string => {
    const details = run.details ?? {};
    const text = (key: string) => (typeof details[key] === 'string' ? (details[key] as string) : '');
    switch (run.status) {
      case 'ok':
        return t(`${K}.details.actions`, {
          count: Array.isArray(details.actions) ? details.actions.length : 0,
        });
      case 'failed':
        return text('error');
      case 'limited':
        return text('reason');
      case 'blocked':
        return t(`${K}.details.blocked`, {
          from: columnTitle(refs, details.from), to: columnTitle(refs, details.to),
          message: text('message'),
        });
      case 'skipped':
        return text('planned') ? t(`${K}.details.skipped`, { planned: moment(text('planned'), i18n.language) }) : '';
      case 'changed':
        if (text('broken')) return t(`${K}.details.broken`, { reason: text('broken') });
        return t(`${K}.details.${run.event === 'created' || run.event === 'deleted' ? run.event : 'updated'}`);
      default:
        return '';
    }
  };
}

export function AutomationLog({ boardKey, automations, canEdit }: {
  boardKey: SharedBoardKey;
  automations: Automation[];
  canEdit: boolean;
}) {
  const { t, i18n } = useTranslation();
  const describe = useRunDetails();
  const [problems, setProblems] = useState(false);
  const [rule, setRule] = useState<number | undefined>();
  const query = useInfiniteQuery<RunsPage, Error, InfiniteData<RunsPage>, readonly unknown[], number | null>({
    queryKey: automationKeys.runs(boardKey, { rule, problems }),
    queryFn: ({ pageParam }) => automationApi.runs(boardKey, { rule, problems, before: pageParam }),
    initialPageParam: null,
    getNextPageParam: (page) => page.next_before,
    enabled: canEdit,
  });

  if (!canEdit) return <p className="text-sm text-muted-foreground">{t(`${K}.adminOnly`)}</p>;
  const runs = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t(`${K}.about`)}</p>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={problems} onCheckedChange={setProblems} />
          {t(`${K}.problems`)}
        </label>
        {automations.length > 0 && (
          <Select value={rule ? String(rule) : ALL} onValueChange={(raw) => setRule(raw === ALL ? undefined : Number(raw))}>
            <SelectTrigger className="h-8 w-72" aria-label={t(`${K}.rule`)}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t(`${K}.allRules`)}</SelectItem>
              {automations.map((item) => (
                <SelectItem key={item.id} value={String(item.id)}>{item.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {query.isLoading ? <Skeleton className="h-32 w-full" /> : runs.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {problems ? t(`${K}.emptyProblems`) : t(`${K}.empty`)}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card" aria-label={t(`${K}.title`)}>
          {runs.map((run) => (
            <li key={run.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="w-32 shrink-0 text-xs text-muted-foreground">{moment(run.created_at, i18n.language)}</span>
              <Badge variant="secondary" className={cn('shrink-0', TONE[run.status])}>
                {t(`${K}.status.${run.status}`)}
              </Badge>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium">{run.rule_name ?? t(`${K}.deletedRule`)}</span>
                  {run.task && (
                    <Link className="text-primary hover:underline" to={`${boardUrl(boardKey)}?card=${run.task.id}`}>
                      {run.task.key} · {run.task.summary}
                    </Link>
                  )}
                </div>
                {describe(run) && <p className="text-xs text-muted-foreground">{describe(run)}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <Button variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t(`${K}.more`)}
        </Button>
      )}
    </div>
  );
}
