/**
 * «Применить шаблон процесса HTQ» (этап S5b, решение K-40, спецификация
 * логики §14): сначала пробный прогон — отчёт, что заведётся, что вернётся к
 * виду шаблона и что уже как надо, с предупреждением, что правки
 * автоматизаций шаблона и колонок заменятся; потом — применение.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { AlertTriangle } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { errorDetail, reportApiError } from '@/lib/apiError';

import { boardKeys } from '../api';
import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import type { PresetReport } from './types';

const K = 'tasks.automation.preset';

function nothingToDo(report: PresetReport): boolean {
  return report.automations.created.length === 0 && report.automations.updated.length === 0
    && report.fields.created.length === 0 && report.labels.created.length === 0
    && report.templates.created.length === 0;
}

function Part({ title, names }: { title: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div>
      <div className="text-sm font-medium">{title}</div>
      <ul className="ml-4 list-disc text-sm text-muted-foreground">
        {names.map((name) => <li key={name}>{name}</li>)}
      </ul>
    </div>
  );
}

export function PresetDialog({ boardKey, open, onOpenChange }: {
  boardKey: SharedBoardKey;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Пробный прогон ничего не записывает — его можно повторять при каждом открытии.
  const preview = useQuery({
    queryKey: ['tasks', 'automation-preset-preview', boardKey.kind, boardKey.id],
    queryFn: () => automationApi.applyPreset(boardKey, true),
    enabled: open,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const apply = useMutation({
    mutationFn: () => automationApi.applyPreset(boardKey, false),
    onSuccess: (report) => {
      for (const queryKey of [automationKeys.board(boardKey), automationKeys.runsPrefix(boardKey),
        boardKeys.settings(boardKey), boardKeys.fields(boardKey), boardKeys.boardPrefix(boardKey)]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      toast.success(t(`${K}.applied`, {
        created: report.automations.created.length, updated: report.automations.updated.length,
      }));
      onOpenChange(false);
    },
    onError: (error) => reportApiError(error, t(`${K}.failed`)),
  });
  const report = preview.data;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(`${K}.title`)}</DialogTitle>
          <DialogDescription>{t(`${K}.about`)}</DialogDescription>
        </DialogHeader>
        {preview.isLoading && <Skeleton className="h-24 w-full" />}
        {preview.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorDetail(preview.error) ?? t(`${K}.previewFailed`)}
          </p>
        )}
        {report && (
          <div className="max-h-80 space-y-3 overflow-y-auto">
            {nothingToDo(report) ? (
              <p className="text-sm">{t(`${K}.nothing`)}</p>
            ) : (
              <>
                <Part title={t(`${K}.created`)} names={report.automations.created} />
                <Part title={t(`${K}.updated`)} names={report.automations.updated} />
                <Part title={t(`${K}.fields`)} names={report.fields.created} />
                <Part title={t(`${K}.labels`)} names={report.labels.created} />
                <Part title={t(`${K}.templates`)} names={report.templates.created} />
              </>
            )}
            <p className="text-xs text-muted-foreground">
              {t(`${K}.unchanged`, { count: report.automations.unchanged.length })}
            </p>
            <p className="flex items-start gap-2 rounded bg-amber-500/10 px-2 py-1.5 text-sm text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{t(`${K}.warning`)}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('tasks.automation.cancel')}</Button>
          <Button disabled={!report || apply.isPending} onClick={() => apply.mutate()}>{t(`${K}.apply`)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
