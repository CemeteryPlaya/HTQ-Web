/**
 * «Начисления» (`/payroll`) — экран бухгалтера (учёт по запросу финансового
 * директора, этап B; `backend/apps/payroll`).
 *
 * Кадровик передаёт утверждённую премию или командировку в бухгалтерию с
 * месяцем начисления; здесь бухгалтер видит, что ждёт начисления, отмечает
 * «начислено» (по одной или пачкой), снимает отметку с комментарием и по
 * командировке вносит авансовый отчёт. Финансовый директор и руководители
 * кадров только смотрят (`payroll.items` `view`). Итоги считаются сервером по
 * всему отбору; «Выгрузить в Excel» — тот же отбор.
 */
import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Calculator, CheckCheck, FileSpreadsheet, Search } from 'lucide-react';

import {
  PAYROLL_KEY, accruePayrollItems, downloadPayrollItems, fetchPayrollItems, payrollListKey,
  type PayrollFilters, type PayrollPurpose, type PayrollStatus,
} from '@/api/payroll';
import { BackToProfile } from '@/components/BackToProfile';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { day, money } from './format';
import { PayrollItemDialog, StatusBadge } from './PayrollItemDialog';

const SELECT = 'flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm';

type StatusFilter = PayrollStatus | 'all';

const STATUSES: { value: StatusFilter; key: string; fallback: string }[] = [
  { value: 'handed', key: 'payroll.filterHanded', fallback: 'Ждут начисления' },
  { value: 'accrued', key: 'payroll.filterAccrued', fallback: 'Начислено' },
  { value: 'all', key: 'payroll.filterAll', fallback: 'Все' },
];

const PURPOSES: { value: PayrollPurpose; key: string; fallback: string }[] = [
  { value: 'bonus', key: 'payroll.purpose.bonus', fallback: 'Премии' },
  { value: 'trip_advance', key: 'payroll.purpose.trip', fallback: 'Командировки' },
  { value: 'training_reimbursement', key: 'payroll.purpose.trainingReimbursement', fallback: 'Обучение: возмещение работнику' },
  { value: 'training_refund', key: 'payroll.purpose.trainingRefund', fallback: 'Обучение: удержание при увольнении' },
];

const PayrollPage = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [status, setStatus] = useState<StatusFilter>('handed');
  const [month, setMonth] = useState('');
  const [purpose, setPurpose] = useState<PayrollPurpose | ''>('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [openId, setOpenId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const filters: PayrollFilters = useMemo(() => ({
    status, month: month || undefined, purpose: purpose || undefined, q: query || undefined,
  }), [status, month, purpose, query]);
  useEffect(() => { setSelected(new Set()); }, [filters]);

  const list = useQuery({
    queryKey: payrollListKey(filters),
    queryFn: () => fetchPayrollItems(filters),
    placeholderData: keepPreviousData,
  });
  const data = list.data;
  const rows = data?.items ?? [];
  const waiting = rows.filter((row) => row.status === 'handed');
  // Колонка выбора — только когда в отборе есть что отметить «начислено».
  const selectable = Boolean(data?.can_edit) && waiting.length > 0;

  const accrue = useMutation({
    mutationFn: () => accruePayrollItems([...selected]),
    onSuccess: (result) => {
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: PAYROLL_KEY });
      toast.success(t('payroll.accruedMany', 'Отмечено начисленными: {{n}}', { n: result.items.length }));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const toggle = (id: number, on: boolean) => setSelected((current) => {
    const next = new Set(current);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const allSelected = waiting.length > 0 && waiting.every((row) => selected.has(row.id));

  const exportXlsx = async () => {
    setExporting(true);
    try {
      await downloadPayrollItems(filters, `Начисления — ${new Date().toLocaleDateString('ru-RU')}.xlsx`);
    } catch (err) {
      reportApiError(err, t('hr.common.unknownError'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className="flex-1">
        <div className="container mx-auto space-y-6 px-4 py-8">
          <div className="flex flex-col gap-4">
            <BackToProfile className="mb-0" />
            <div>
              <div className="flex items-center gap-2 text-sm uppercase tracking-[0.3em] text-muted-foreground">
                <Calculator className="h-4 w-4" aria-hidden />
                {t('payroll.eyebrow', 'Бухгалтерия')}
              </div>
              <h1 className="font-display text-3xl font-semibold text-foreground">
                {t('payroll.title', 'Начисления')}
              </h1>
              <p className="max-w-3xl text-muted-foreground">
                {t('payroll.subtitle', 'Премии, командировки и обучение, переданные кадрами в бухгалтерию. Отметьте «начислено», когда сумма вошла в расчёт зарплаты; по командировке внесите авансовый отчёт. Удержание из зарплаты — не больше 50 % в месяц (ст. 115 ТК РК).')}
              </p>
            </div>
          </div>

          {/* Месяцы: сколько ждёт начисления и сколько начислено. */}
          {data && data.months.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
              aria-label={t('payroll.monthsLabel', 'Месяцы начисления')}>
              {data.months.slice(0, 4).map((m) => {
                const key = m.month.slice(0, 7);
                return (
                  <li key={m.month}>
                    <button type="button" aria-pressed={month === key}
                      onClick={() => setMonth(month === key ? '' : key)}
                      className={cn('h-full w-full rounded-2xl border bg-card p-4 text-left transition-colors hover:bg-muted/40',
                        month === key && 'border-primary ring-1 ring-primary')}>
                      <div className="text-sm font-medium capitalize">{m.label}</div>
                      <div className="mt-2 text-sm">
                        <span className="text-amber-700 dark:text-amber-300">
                          {t('payroll.monthHanded', 'ждёт: {{n}}', { n: m.handed })}
                        </span>
                        {Number(m.handed_amount) > 0 && <span className="ml-1 tabular-nums text-muted-foreground">· {money(m.handed_amount)}</span>}
                      </div>
                      <div className="text-sm">
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {t('payroll.monthAccrued', 'начислено: {{n}}', { n: m.accrued })}
                        </span>
                        {Number(m.accrued_amount) > 0 && <span className="ml-1 tabular-nums text-muted-foreground">· {money(m.accrued_amount)}</span>}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <ToggleGroup type="single" value={status} className="flex-wrap justify-start"
              onValueChange={(v) => { if (v) setStatus(v as StatusFilter); }}
              aria-label={t('payroll.statusLabel', 'Статус')}>
              {STATUSES.map((s) => (
                <ToggleGroupItem key={s.value} value={s.value} size="sm">{t(s.key, s.fallback)}</ToggleGroupItem>
              ))}
            </ToggleGroup>
            {selectable && selected.size > 0 && (
              <Button size="sm" className="gap-1.5 self-start sm:ml-auto sm:self-auto"
                disabled={accrue.isPending} onClick={() => accrue.mutate()}>
                <CheckCheck className="h-4 w-4" aria-hidden />
                {t('payroll.accrueSelected', 'Отметить начисленными ({{n}})', { n: selected.size })}
              </Button>
            )}
          </div>

          <div className="grid gap-2 rounded-2xl border bg-card p-3 sm:grid-cols-[11rem_minmax(12rem,18rem)_minmax(0,1fr)_auto] sm:items-end"
            role="group" aria-label={t('payroll.filtersLabel', 'Отбор позиций')}>
            <label className="grid gap-1 text-xs text-muted-foreground">
              {t('payroll.month', 'Месяц начисления')}
              <select className={SELECT} value={month} onChange={(e) => setMonth(e.target.value)}>
                <option value="">{t('payroll.anyMonth', 'Все')}</option>
                {(data?.months ?? []).map((m) => (
                  <option key={m.month} value={m.month.slice(0, 7)}>{m.label}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              {t('payroll.purposeLabel', 'Документ')}
              <select className={SELECT} value={purpose}
                onChange={(e) => setPurpose(e.target.value as PayrollPurpose | '')}>
                <option value="">{t('payroll.anyPurpose', 'Все')}</option>
                {PURPOSES.map((p) => <option key={p.value} value={p.value}>{t(p.key, p.fallback)}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              {t('payroll.search', 'Поиск')}
              <span className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" aria-hidden />
                <Input className="h-9 pl-9" value={search} onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('payroll.searchPlaceholder', 'Сотрудник, документ, номер')} />
              </span>
            </label>
            <Button size="sm" variant="outline" className="h-9 gap-1.5" disabled={exporting || !data}
              onClick={() => { void exportXlsx(); }}>
              <FileSpreadsheet className="h-4 w-4" aria-hidden />
              {t('hr.docs.export', 'Выгрузить в Excel')}
            </Button>
          </div>

          <div className="overflow-x-auto rounded-2xl border bg-card">
            {list.isLoading && <Skeleton className="m-4 h-24" />}
            {list.isError && (
              <p className="p-6 text-center text-sm text-destructive">
                {t('payroll.loadError', 'Не удалось загрузить начисления')}
              </p>
            )}
            {data && (
              <Table>
                <TableHeader>
                  <TableRow>
                    {selectable && (
                      <TableHead className="w-10">
                        <Checkbox checked={allSelected} disabled={waiting.length === 0}
                          aria-label={t('payroll.selectAll', 'Выбрать все, что ждёт начисления')}
                          onCheckedChange={(on) => setSelected(on ? new Set(waiting.map((row) => row.id)) : new Set())} />
                      </TableHead>
                    )}
                    <TableHead>{t('payroll.employee', 'Сотрудник')}</TableHead>
                    <TableHead>{t('payroll.document', 'Документ')}</TableHead>
                    <TableHead className="hidden md:table-cell">{t('payroll.month', 'Месяц начисления')}</TableHead>
                    <TableHead className="text-right">{t('payroll.amount', 'Сумма')}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t('payroll.statusLabel', 'Статус')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={selectable ? 6 : 5} className="py-10 text-center text-muted-foreground">
                        {status === 'handed'
                          ? t('payroll.emptyHanded', 'Ничего не ждёт начисления.')
                          : t('payroll.empty', 'В этом отборе позиций нет.')}
                      </TableCell>
                    </TableRow>
                  )}
                  {rows.map((row) => (
                    <TableRow key={row.id} className="cursor-pointer hover:bg-muted/40" onClick={() => setOpenId(row.id)}>
                      {selectable && (
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          {row.status === 'handed' && (
                            <Checkbox checked={selected.has(row.id)}
                              aria-label={t('payroll.select', 'Выбрать: {{title}}', { title: row.title })}
                              onCheckedChange={(on) => toggle(row.id, Boolean(on))} />
                          )}
                        </TableCell>
                      )}
                      <TableCell>
                        <div className="font-medium">{row.employee_name}</div>
                        <div className="text-xs text-muted-foreground">
                          {[row.personnel_number && t('hr.personnelFile.cover.personnelNumber', 'таб. № {{n}}', { n: row.personnel_number }),
                            row.department_name].filter(Boolean).join(' · ')}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">
                        <div>{row.purpose_label}</div>
                        <div className="text-xs text-muted-foreground">
                          {row.reg_number || t('payroll.noNumber', 'без номера')}
                        </div>
                        {/* На узком экране — месяц и статус здесь. */}
                        <div className="text-xs text-muted-foreground sm:hidden">
                          {row.month_label} · {row.status === 'accrued' ? t('payroll.status.accrued', 'Начислено') : t('payroll.status.handed', 'Ждёт начисления')}
                        </div>
                      </TableCell>
                      <TableCell className="hidden text-sm capitalize md:table-cell">{row.month_label}</TableCell>
                      <TableCell className="whitespace-nowrap text-right text-sm tabular-nums">
                        {/* Удержание — со знаком минус: в «Итого» начислений оно не входит. */}
                        {row.amount
                          ? `${row.direction === 'deduction' ? '−' : ''}${money(row.amount)}`
                          : <span className="text-muted-foreground">{t('payroll.noAmountShort', 'считает бухгалтерия')}</span>}
                        {row.actual_amount != null && (
                          <div className="text-xs text-muted-foreground">
                            {t('payroll.actualShort', 'факт {{amount}}', { amount: money(row.actual_amount) })}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <StatusBadge status={row.status} />
                        {row.accrued_at && <div className="mt-1 text-xs text-muted-foreground">{day(row.accrued_at)}</div>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                {data.totals.count > 0 && (
                  <TableFooter>
                    <TableRow>
                      <TableCell colSpan={selectable ? 3 : 2} className="text-sm font-semibold">
                        {t('payroll.totalCount', 'Итого: {{n}}', { n: data.totals.count })}
                        {data.totals.without_amount > 0 && (
                          <span className="ml-2 font-normal text-muted-foreground">
                            {t('payroll.withoutAmount', 'без суммы: {{n}}', { n: data.totals.without_amount })}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="hidden md:table-cell" />
                      <TableCell className="whitespace-nowrap text-right text-sm font-semibold tabular-nums">
                        {/* Начисления и удержания — раздельно: сумма «начислено − удержано»
                            бухгалтеру ничего не говорит. */}
                        {(Number(data.totals.accruals) > 0 || Number(data.totals.deductions) === 0)
                          && <div>{money(data.totals.accruals)}</div>}
                        {Number(data.totals.deductions) > 0 && (
                          <div className="font-normal text-muted-foreground">
                            {t('payroll.deductionsTotal', 'удержания −{{amount}}', { amount: money(data.totals.deductions) })}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell" />
                    </TableRow>
                  </TableFooter>
                )}
              </Table>
            )}
            {data?.truncated && (
              <p className="border-t px-4 py-2 text-xs text-muted-foreground">
                {t('payroll.truncated', 'Показаны {{shown}} из {{total}} — сузьте отбор. Итоги посчитаны по всем {{total}}.',
                  { shown: rows.length, total: data.total })}
              </p>
            )}
          </div>
        </div>
      </main>
      <Footer />
      <PayrollItemDialog itemId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
};

export default PayrollPage;
