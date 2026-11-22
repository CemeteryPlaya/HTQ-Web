/**
 * Закрытие и архив личного дела (этап 5) — полоса под реквизитами обложки.
 *
 * Путь дела после увольнения — ручные действия кадровика: закрыть (дата
 * закрытия — вторая крайняя дата обложки), изъять документы временного
 * хранения, передать в архив организации. Пока сотрудник работает, полосы нет.
 * Правила и замки — на сервере (`backend/apps/hr/personnel_file/archive.py`);
 * здесь — что сейчас с делом, какой шаг следующий и чем он грозит.
 * Предупреждения в диалоге не запрещают действие: решает кадровик.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Archive, FolderClosed, FolderOpen, Lock, TriangleAlert } from 'lucide-react';

import {
  PERSONNEL_FILES_KEY, personnelFileAction, personnelFileKey,
  type PersonnelFile, type PersonnelFileAction,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { DateInput, fromIsoDate } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { todayIso } from './age';

interface Pending {
  action: PersonnelFileAction;
  title: string;
  hint: string;
  confirm: string;
  /** Есть ли у действия дата (закрыть, изъять, передать). */
  dated: boolean;
  defaultDate: string;
  warnings: string[];
  /** Что именно затронет действие (изъятие — перечень документов). */
  list?: string[];
}

/** Документы временного хранения, ещё лежащие в деле: «Пункт: заголовок». */
function temporaryDocuments(data: PersonnelFile): string[] {
  return data.blocks.flatMap((block) => block.items)
    .filter((item) => item.archive_extract)
    .flatMap((item) => item.documents
      .filter((doc) => doc.entry && !doc.entry.extracted_at)
      .map((doc) => `${item.title}: ${doc.entry?.title || doc.name}`));
}

export function ArchiveStrip({ data }: { data: PersonnelFile }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const [date, setDate] = useState('');
  const { archive } = data;
  const employeeId = data.employee_id;

  const run = useMutation({
    mutationFn: ({ action, on }: { action: PersonnelFileAction; on?: string }) =>
      personnelFileAction(employeeId, action, on),
    onSuccess: (next, { action }) => {
      qc.setQueryData(personnelFileKey(employeeId), next);
      qc.invalidateQueries({ queryKey: PERSONNEL_FILES_KEY });
      toast.success(t(`hr.personnelFile.archive.done.${action}`));
      setPending(null);
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  if (archive.state === 'open') return null;

  const ask = (next: Pending) => {
    setDate(next.defaultDate);
    setPending(next);
  };
  const sheetsWarning = archive.sheets_missing > 0
    ? [t('hr.personnelFile.archive.warnSheets', { n: archive.sheets_missing })] : [];

  const askClose = () => ask({
    action: 'close',
    title: t('hr.personnelFile.archive.closeTitle'),
    hint: t('hr.personnelFile.archive.closeHint'),
    confirm: t('hr.personnelFile.archive.close'),
    dated: true,
    defaultDate: data.termination_date && data.termination_date <= todayIso()
      ? data.termination_date : todayIso(),
    warnings: [
      ...(data.summary.missing > 0
        ? [t('hr.personnelFile.archive.warnMissing', { n: data.summary.missing })] : []),
      ...sheetsWarning,
    ],
  });
  const askExtract = () => ask({
    action: 'extract',
    title: t('hr.personnelFile.archive.extractTitle'),
    hint: t('hr.personnelFile.archive.extractHint'),
    confirm: t('hr.personnelFile.archive.extract'),
    dated: true,
    defaultDate: todayIso(),
    warnings: [],
    list: temporaryDocuments(data),
  });
  const askHandOver = () => ask({
    action: 'archive',
    title: t('hr.personnelFile.archive.handOverTitle'),
    hint: t('hr.personnelFile.archive.handOverHint'),
    confirm: t('hr.personnelFile.archive.handOver'),
    dated: true,
    defaultDate: todayIso(),
    warnings: [
      ...(archive.to_extract > 0
        ? [t('hr.personnelFile.archive.warnExtract', { n: archive.to_extract })] : []),
      ...(!archive.due ? [t('hr.personnelFile.archive.warnEarly', { rule: archive.rule })] : []),
      ...sheetsWarning,
    ],
  });
  const askTakeBack = () => ask({
    action: 'unarchive',
    title: t('hr.personnelFile.archive.takeBackTitle'),
    hint: t('hr.personnelFile.archive.takeBackHint'),
    confirm: t('hr.personnelFile.archive.takeBack'),
    dated: false,
    defaultDate: '',
    warnings: [],
  });

  const tone = archive.state === 'archived'
    ? 'border-border bg-muted/40'
    : archive.state === 'to_close' || archive.due
      ? 'border-amber-500/40 bg-amber-500/10'
      : 'border-sky-500/30 bg-sky-500/5';
  const Icon = archive.state === 'archived' ? Lock
    : archive.state === 'closed' ? FolderClosed : FolderOpen;

  // Текст — сверху, кнопки — строкой под ним: у закрытого дела их до трёх, и
  // рядом с текстом они сжимали его в узкую колонку.
  return (
    <div className={cn('grid gap-3 rounded-2xl border px-4 py-3', tone)}
      role="status" aria-label={t('hr.personnelFile.archive.label')}>
      <div className="flex min-w-0 items-start gap-2.5 text-sm">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 space-y-0.5">
          {archive.state === 'to_close' && (
            <p>{t('hr.personnelFile.archive.toClose', { date: fromIsoDate(data.termination_date) })}</p>
          )}
          {archive.state === 'closed' && (
            <>
              <p className="font-medium">
                {t('hr.personnelFile.archive.closed', { date: fromIsoDate(data.file.closed_at) })}
              </p>
              <p className="text-muted-foreground">
                {archive.due
                  ? t('hr.personnelFile.archive.due', { rule: archive.rule })
                  : t('hr.personnelFile.archive.dueFrom', { date: fromIsoDate(archive.due_at), rule: archive.rule })}
              </p>
              {archive.to_extract > 0 && (
                <p className="text-muted-foreground">
                  {t('hr.personnelFile.archive.toExtract', { n: archive.to_extract })}
                </p>
              )}
            </>
          )}
          {archive.state === 'archived' && (
            <p>{t('hr.personnelFile.archive.archived', { date: fromIsoDate(data.file.handed_to_archive_at) })}</p>
          )}
        </div>
      </div>

      {data.can_edit && (
        <div className="flex flex-wrap items-center gap-2 sm:pl-[26px]">
          {archive.state === 'to_close' && (
            <Button size="sm" onClick={askClose}>{t('hr.personnelFile.archive.close')}</Button>
          )}
          {archive.state === 'closed' && (
            <>
              {archive.to_extract > 0 && (
                <Button size="sm" variant="outline" onClick={askExtract}>
                  {t('hr.personnelFile.archive.extract')}
                </Button>
              )}
              <Button size="sm" variant={archive.due ? 'default' : 'outline'} className="gap-1.5"
                onClick={askHandOver}>
                <Archive className="h-4 w-4" aria-hidden />
                {t('hr.personnelFile.archive.handOver')}
              </Button>
              <Button size="sm" variant="ghost" disabled={run.isPending}
                onClick={() => run.mutate({ action: 'reopen' })}>
                {t('hr.personnelFile.archive.reopen')}
              </Button>
            </>
          )}
          {archive.state === 'archived' && (
            <Button size="sm" variant="ghost" onClick={askTakeBack}>
              {t('hr.personnelFile.archive.takeBack')}
            </Button>
          )}
        </div>
      )}

      <Dialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
        {pending && (
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{pending.title}</DialogTitle>
              <DialogDescription>{pending.hint}</DialogDescription>
            </DialogHeader>
            {pending.list && pending.list.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {pending.list.map((line) => <li key={line}>{line}</li>)}
              </ul>
            )}
            {pending.dated && (
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium">{t('hr.personnelFile.archive.date')}</span>
                {/* Ширина — у обёртки: у DateInput кнопка календаря стоит у
                    правого края своего блока, а не поля. */}
                <div className="w-40">
                  <DateInput value={date} onChange={setDate} />
                </div>
              </label>
            )}
            {pending.warnings.length > 0 && (
              <ul className="space-y-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                {pending.warnings.map((warning) => (
                  <li key={warning} className="flex items-start gap-2">
                    <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
                    <span>{warning}</span>
                  </li>
                ))}
              </ul>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setPending(null)}>{t('common.cancel', 'Отмена')}</Button>
              <Button
                disabled={run.isPending || (pending.dated && !date)}
                onClick={() => run.mutate({ action: pending.action, on: pending.dated ? date : undefined })}
              >
                {pending.confirm}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

export default ArchiveStrip;
