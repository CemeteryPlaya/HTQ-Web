/**
 * «ЕСУТД» — что внести в Единую систему учёта трудовых договоров
 * (`/hr/esutd`, пункт меню кадров рядом с «Личными делами»).
 *
 * Строка — невнесённое событие: заключение договора, допсоглашение или
 * прекращение (в том числе уволенный, чей договор не прекращён). Срок и
 * просрочку считает сервер (`backend/apps/hr/personnel_file/esutd.py`), строки
 * идут по сроку — ближайший первым. «Внесено в ЕСУТД» ставит дату прямо из
 * строки; та же отметка есть в разделе «Трудовой договор» личного дела.
 *
 * Права — узел `hr.personnel_file`: `view` видит реестр, `edit` отмечает.
 * Область — как у реестра личных дел (свой отдел или вся компания).
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  ESUTD_KEY, PERSONNEL_FILES_KEY, contractsKey, fetchEsutd, markEsutd, personnelFileKey,
  type EsutdRow,
} from '@/api/personnelFile';
import HRLayout from '@/components/hr/HRLayout';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { EsutdMark, EsutdStatus } from './esutdUi';

type Filter = 'all' | 'overdue' | 'soon';

/** «Срок на исходе» — сегодня, завтра или послезавтра. */
const SOON_DAYS = 2;

const FILTERS: { value: Filter; key: string; fallback: string; test: (r: EsutdRow) => boolean }[] = [
  { value: 'all', key: 'hr.esutd.filterAll', fallback: 'Все', test: () => true },
  { value: 'overdue', key: 'hr.esutd.filterOverdue', fallback: 'Просрочено', test: (r) => r.status === 'overdue' },
  { value: 'soon', key: 'hr.esutd.filterSoon', fallback: 'Срок на исходе', test: (r) => r.status === 'pending' && r.days <= SOON_DAYS },
];

const EVENT_FALLBACK: Record<EsutdRow['kind'], string> = {
  conclusion: 'Заключение договора',
  amendment: 'Допсоглашение',
  termination: 'Прекращение договора',
};

const EsutdPage = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const query = useQuery({ queryKey: ESUTD_KEY, queryFn: fetchEsutd });
  const all = useMemo(() => query.data?.items ?? [], [query.data]);
  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.value, all.filter(f.test).length])) as Record<Filter, number>,
    [all],
  );
  const rows = useMemo(
    () => all.filter(FILTERS.find((f) => f.value === filter)?.test ?? (() => true)),
    [all, filter],
  );

  const mark = useMutation({
    mutationFn: ({ row, date }: { row: EsutdRow; date: string }) => markEsutd(row, date),
    onSuccess: (result, { row }) => {
      qc.setQueryData(contractsKey(row.employee_id), result);
      qc.invalidateQueries({ queryKey: ESUTD_KEY });
      qc.invalidateQueries({ queryKey: personnelFileKey(row.employee_id) });
      qc.invalidateQueries({ queryKey: PERSONNEL_FILES_KEY });
      toast.success(t('hr.esutd.marked', 'Отмечено: внесено в ЕСУТД'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const canEdit = query.data?.can_edit ?? false;

  return (
    <HRLayout
      title={t('hr.esutd.title', 'ЕСУТД: что внести')}
      subtitle={t('hr.esutd.subtitle',
        'Заключение — 5 рабочих дней со дня подписания, изменения и продление — 15 календарных дней, прекращение — 3 рабочих дня (приказ МТСЗН РК № 353).')}
    >
      <ToggleGroup
        type="single"
        value={filter}
        onValueChange={(v) => { if (v) setFilter(v as Filter); }}
        className="flex-wrap justify-start"
        aria-label={t('hr.esutd.filterLabel', 'Какие события показать')}
      >
        {FILTERS.map((f) => (
          <ToggleGroupItem key={f.value} value={f.value} size="sm" className="gap-1.5">
            {t(f.key, f.fallback)}
            <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums',
              f.value === 'overdue' && counts.overdue > 0
                ? 'bg-red-500/15 text-red-700 dark:text-red-300' : 'bg-muted')}>
              {counts[f.value]}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <div className="overflow-x-auto rounded-2xl border bg-card">
        {query.isLoading && <Skeleton className="m-4 h-24" />}
        {query.isError && (
          <p className="p-6 text-center text-sm text-destructive">
            {t('hr.esutd.loadError', 'Не удалось загрузить реестр ЕСУТД')}
          </p>
        )}
        {query.data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('hr.esutd.employee', 'Сотрудник')}</TableHead>
                <TableHead>{t('hr.esutd.event', 'Что внести')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('hr.esutd.deadline', 'Срок')}</TableHead>
                {canEdit && (
                  <TableHead className="hidden text-right sm:table-cell">{t('hr.esutd.action', 'Отметка')}</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="py-10 text-center text-muted-foreground">
                    {all.length === 0
                      ? t('hr.esutd.empty', 'Всё внесено: по договорам в вашей области ждать нечего.')
                      : t('hr.esutd.emptyFilter', 'В этом отборе событий нет.')}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell>
                    <Link
                      to={`/hr/employees/${row.employee_id}?tab=personnel-file&section=contract`}
                      className="font-medium hover:underline focus-visible:underline"
                    >
                      {row.employee_name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {[row.position_title, row.department_name].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="text-sm">{t(`hr.esutd.events.${row.kind}`, EVENT_FALLBACK[row.kind])}
                      {row.kind === 'amendment' && <span className="text-muted-foreground"> — {row.label.toLowerCase()}</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">{row.document}</div>
                    {/* На узком экране колонок «Срок» и «Отметка» нет — они здесь. */}
                    <EsutdStatus state={row} className="mt-1 md:hidden" />
                    {canEdit && (
                      <div className="mt-2 sm:hidden">
                        <EsutdMark busy={mark.isPending} onSave={(date) => mark.mutate({ row, date })} />
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="hidden md:table-cell"><EsutdStatus state={row} /></TableCell>
                  {canEdit && (
                    <TableCell className="hidden text-right sm:table-cell">
                      <EsutdMark busy={mark.isPending} onSave={(date) => mark.mutate({ row, date })} />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </HRLayout>
  );
};

export default EsutdPage;
