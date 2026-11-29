/**
 * «Журнал регистрации» кадровых документов (`/hr/registration-journal`) —
 * учёт по запросу финансового директора.
 *
 * Журнал — номера одного вида документов за год по порядку: «Приказы по
 * личному составу» (к), «Отпуска» (о), «Командировки» (км), «Поощрения» (п),
 * «Взыскания» (в). Видны записи, аннулированные номера с причиной и пропуски
 * номеров (их даёт только ручной номер). Журналы ведут на всю компанию:
 * кадровику с областью отдела страница объясняет, почему пусто.
 *
 * Индекс, название журнала и последний бумажный номер года (с него система
 * продолжит нумерацию) меняет руководитель кадровой службы.
 */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { FileSpreadsheet, TriangleAlert } from 'lucide-react';

import {
  HR_DOCS_SETTINGS_KEY, downloadRegistrationJournal, fetchHrDocsSettings, fetchRegistrationJournal,
  putHrDocsSettings, registrationJournalKey, type JournalSetting, type RegistrationJournal,
} from '@/api/hrDocs';
import HRLayout from '@/components/hr/HRLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

const SELECT = 'flex h-9 rounded-md border border-input bg-background px-2.5 text-sm';

function JournalSettingsCard({ journal, year }: { journal: JournalSetting; year: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [index, setIndex] = useState(journal.index);
  const [title, setTitle] = useState(journal.title);
  const [start, setStart] = useState('');
  useEffect(() => { setIndex(journal.index); setTitle(journal.title); setStart(''); }, [journal]);

  const save = useMutation({
    mutationFn: () => putHrDocsSettings({
      [journal.code]: {
        index: index.trim(),
        title: title.trim(),
        ...(start !== '' ? { start: { year, number: Number(start) } } : {}),
      },
    }),
    onSuccess: (data) => {
      qc.setQueryData(HR_DOCS_SETTINGS_KEY, data);
      qc.invalidateQueries({ queryKey: ['hr-registration-journal'] });
      qc.invalidateQueries({ queryKey: ['hr-docs'] });
      toast.success(t('hr.journal.settingsSaved', 'Настройки журнала сохранены'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('hr.journal.settingsTitle', 'Настройки журнала')}</CardTitle>
        <CardDescription>
          {t('hr.journal.settingsHint', 'Индекс меняет только новые номера: уже выданные остаются как были.')}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_12rem]">
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">{t('hr.journal.index', 'Индекс')}</span>
          <Input value={index} onChange={(e) => setIndex(e.target.value)} maxLength={8}
            placeholder={journal.default_index} className="font-mono" />
        </label>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">{t('hr.journal.name', 'Название')}</span>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={255}
            placeholder={journal.default_title} />
        </label>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">{t('hr.journal.paperLast', 'Последний номер на бумаге, {{year}}', { year })}</span>
          <Input value={start} onChange={(e) => setStart(e.target.value.replace(/\D/g, ''))}
            inputMode="numeric" placeholder="—" />
        </label>
        <p className="text-xs text-muted-foreground sm:col-span-3">
          {t('hr.journal.paperHint', 'Если журнал до системы вёлся на бумаге, укажите последний выданный номер — система продолжит со следующего.')}
        </p>
        <div className="flex justify-end sm:col-span-3">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? t('hr.common.saving', 'Сохранение…') : t('hr.common.save', 'Сохранить')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const RegistrationJournalPage = () => {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const thisYear = new Date().getFullYear();
  const year = Number(params.get('year')) || thisYear;
  const settings = useQuery({ queryKey: HR_DOCS_SETTINGS_KEY, queryFn: fetchHrDocsSettings });
  const visible = (settings.data?.journals ?? []).filter((j) => j.visible);
  const wanted = params.get('journal') as RegistrationJournal | null;
  const current = visible.find((j) => j.code === wanted) ?? visible[0];
  const allowed = Boolean(settings.data?.can_view_journals && current);

  const journal = useQuery({
    queryKey: current ? registrationJournalKey(current.code, year) : ['hr-registration-journal', 'none'],
    queryFn: () => fetchRegistrationJournal(current!.code, year),
    enabled: allowed,
  });
  const [exporting, setExporting] = useState(false);

  const choose = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([key, value]) => next.set(key, value));
    setParams(next, { replace: true });
  };
  const exportXlsx = async () => {
    if (!current) return;
    setExporting(true);
    try {
      await downloadRegistrationJournal(current.code, year, `Журнал регистрации «${current.title}» ${year}.xlsx`);
    } catch (err) {
      reportApiError(err, t('hr.common.unknownError'));
    } finally {
      setExporting(false);
    }
  };

  const title = t('hr.journal.title', 'Журнал регистрации');
  const subtitle = t('hr.journal.subtitle', 'Номера кадровых документов по журналам: приказы по личному составу, отпуска, командировки, поощрения, взыскания.');

  if (settings.isLoading) {
    return <HRLayout title={title} subtitle={subtitle}><Skeleton className="h-40 rounded-2xl" /></HRLayout>;
  }
  if (!allowed || !current) {
    return (
      <HRLayout title={title} subtitle={subtitle}>
        <p className="rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground">
          {settings.data && !settings.data.can_view_journals
            ? t('hr.journal.companyOnly', 'Журналы регистрации ведут на всю компанию — они видны кадровику с областью «вся компания».')
            : t('hr.journal.noAccess', 'Нет доступа к журналам регистрации.')}
        </p>
      </HRLayout>
    );
  }

  const data = journal.data;
  const years = Array.from({ length: 5 }, (_, i) => thisYear - i);

  return (
    <HRLayout title={title} subtitle={subtitle}>
      <nav className="flex flex-wrap gap-1 rounded-2xl border bg-card p-1.5" aria-label={t('hr.journal.choose', 'Журналы')}>
        {visible.map((j) => (
          <button key={j.code} type="button" onClick={() => choose({ journal: j.code })}
            aria-current={j.code === current.code ? 'page' : undefined}
            className={cn('rounded-xl px-3 py-1.5 text-sm transition-colors',
              j.code === current.code ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
            {j.title} <span className="font-mono opacity-80">«{j.index}»</span>
          </button>
        ))}
      </nav>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <p className="text-xs text-muted-foreground">
          {t('hr.journal.storage', 'Срок хранения журнала: {{storage}}', { storage: current.storage })}
        </p>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            {t('hr.journal.year', 'Год')}
            <select className={SELECT} value={year} onChange={(e) => choose({ year: e.target.value })}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </label>
          <Button size="sm" variant="outline" className="gap-1.5" disabled={exporting || !data}
            onClick={() => { void exportXlsx(); }}>
            <FileSpreadsheet className="h-4 w-4" aria-hidden />
            {t('hr.docs.export', 'Выгрузить в Excel')}
          </Button>
        </div>
      </div>

      {data && data.gaps_count > 0 && (
        <p role="status" className="flex items-start gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          {t('hr.journal.gaps', 'Пропущены номера: {{list}}{{more}}. Пропуски появляются от номеров, заданных вручную.',
            { list: data.gaps.join(', '), more: data.gaps_count > data.gaps.length ? ` (+${data.gaps_count - data.gaps.length})` : '' })}
        </p>
      )}

      <div className="overflow-x-auto rounded-2xl border bg-card">
        {journal.isLoading && <Skeleton className="m-4 h-24" />}
        {journal.isError && (
          <p className="p-6 text-center text-sm text-destructive">{t('hr.journal.loadError', 'Не удалось загрузить журнал')}</p>
        )}
        {data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-24">{t('hr.journal.number', 'Номер')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('hr.journal.regDate', 'Дата')}</TableHead>
                <TableHead>{t('hr.journal.document', 'Документ')}</TableHead>
                <TableHead className="hidden whitespace-nowrap md:table-cell">{t('hr.journal.personnelNumber', 'Таб. №')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('hr.journal.mark', 'Отметка')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {t('hr.journal.empty', 'В {{year}} году в этом журнале номеров ещё нет.', { year })}
                  </TableCell>
                </TableRow>
              )}
              {data.rows.map((row) => (
                <TableRow key={row.id} className={cn(row.annulled_at && 'text-muted-foreground')}>
                  <TableCell className={cn('font-mono font-semibold', row.annulled_at && 'line-through')}>{row.number}</TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{fromIsoDate(row.reg_date)}</TableCell>
                  <TableCell className="text-sm">
                    {/* Заголовок — снимок на день регистрации, с ФИО: отдельной
                        колонки сотрудника нет, чтобы имя не стояло дважды. */}
                    {row.url ? <Link to={row.url} className="hover:underline">{row.title}</Link> : row.title}
                    {/* На узком экране — дата, табельный номер и отметка под документом. */}
                    <div className="text-xs text-muted-foreground md:hidden">
                      {[fromIsoDate(row.reg_date),
                        row.personnel_number && t('hr.personnelFile.cover.personnelNumber', 'таб. № {{n}}', { n: row.personnel_number }),
                        row.annulled_at && t('hr.journal.annulledShort', 'аннулирован')].filter(Boolean).join(' · ')}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm tabular-nums md:table-cell">
                    {row.personnel_number || <span className="text-muted-foreground/60">—</span>}
                  </TableCell>
                  <TableCell className="hidden text-xs md:table-cell">
                    {row.annulled_at
                      ? t('hr.journal.annulled', 'аннулирован {{date}}: {{reason}}',
                        { date: fromIsoDate(row.annulled_at.slice(0, 10)), reason: row.annul_reason })
                      : row.manual ? t('hr.journal.manual', 'номер задан вручную') : ''}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {data && data.base > 0 && (
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            {t('hr.journal.base', 'Номера до {{n}} выданы на бумаге до запуска системы.', { n: data.base })}
          </p>
        )}
      </div>

      {settings.data?.can_edit && <JournalSettingsCard journal={current} year={year} />}
    </HRLayout>
  );
};

export default RegistrationJournalPage;
