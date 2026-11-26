/**
 * «Кадровые документы» — приказы, премии, поощрения, взыскания, отпуска,
 * командировки и график отпусков (личное дело, этап 4).
 *
 * Один экран, вкладка — из адреса: `/hr/orders`, `/hr/bonuses`, … Карточка
 * документа — `/hr/<тип>/<id>`: на эти адреса ведут уведомления согласования
 * (`apps/hr/approval_hooks.py`). Новый документ — `?new=1`, с выбранным
 * сотрудником — `?new=1&employee_id=5` (так ведёт ссылка из личного дела);
 * так же заполняется любое поле формы типа — «Уволить» в реестре сотрудников
 * ведёт на `/hr/orders?new=1&kind=dismiss&employee_id=…&position_id=…&department_id=…`.
 *
 * Вкладки видны по правам: приказы — `hr.orders`, премии, поощрения и
 * взыскания — `hr.incentives`, отпуска, командировки и график —
 * `hr.absences` (`access/0032`). Нет права на открытую вкладку — экран
 * уводит на первую разрешённую.
 *
 * Учёт (запрос финансового директора): отбор, поиск и счётчики вкладок
 * считает сервер; у документа — регистрационный номер «12-к»; у денежных
 * типов — колонка суммы; строка «Итого» — по всему отбору, даже когда строк
 * больше показанных 500; «Выгрузить в Excel» — тот же отбор.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BookOpenCheck, FileSpreadsheet, Plus, Search } from 'lucide-react';

import {
  HR_DOCS_SETTINGS_KEY, downloadHrDocs, fetchHrDoc, fetchHrDocs, fetchHrDocsSettings, hrDocKey,
  hrDocsListKey, isHrDocKey, type HrDocFilters,
} from '@/api/hrDocs';
import HRLayout from '@/components/hr/HRLayout';
import { ApprovalStateBadge } from '@/components/signoff/states';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { CONFIG, DOC_CONFIGS, money } from './docConfig';
import { HrDocDialog } from './HrDocDialog';
import { HrDocsFilters } from './HrDocsFilters';

type StateFilter = 'all' | 'draft' | 'pending' | 'approved';

const STATE_FILTERS: { value: StateFilter; key: string; fallback: string }[] = [
  { value: 'all', key: 'hr.docs.filterAll', fallback: 'Все' },
  { value: 'draft', key: 'hr.docs.filterDraft', fallback: 'Черновики' },
  { value: 'pending', key: 'hr.docs.filterPending', fallback: 'На согласовании' },
  { value: 'approved', key: 'hr.docs.filterApproved', fallback: 'Утверждено' },
];

const NO_FLAGS = {
  can_create: false, can_edit: false, can_delete: false, can_register: false,
  can_register_manual: false, sees_salary: false, edits_salary: false,
};

const HrDocsPage = () => {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const permissions = usePermissions();

  const segment = location.pathname.split('/')[2];
  const doc = isHrDocKey(segment) ? segment : 'orders';
  const config = CONFIG[doc];
  const tabs = DOC_CONFIGS.filter((c) => permissions.can(c.node, 'view'));
  const allowed = permissions.can(config.node, 'view');

  // Отбор — свой у каждой вкладки (виды и деньги у типов разные).
  const [filters, setFilters] = useState<HrDocFilters>({});
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [exporting, setExporting] = useState(false);
  useEffect(() => { setFilters({}); setSearch(''); setQuery(''); }, [doc]);
  // Поиск уходит на сервер не на каждую букву.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const requestFilters = useMemo(() => ({ ...filters, q: query || undefined }), [filters, query]);

  const list = useQuery({
    queryKey: hrDocsListKey(doc, requestFilters),
    queryFn: () => fetchHrDocs(doc, requestFilters),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });
  const settings = useQuery({ queryKey: HR_DOCS_SETTINGS_KEY, queryFn: fetchHrDocsSettings, enabled: allowed });
  const openId = params.id ? Number(params.id) : null;
  const single = useQuery({
    queryKey: openId ? hrDocKey(doc, openId) : ['hr-docs', doc, 'none'],
    queryFn: () => fetchHrDoc(doc, openId as number),
    enabled: allowed && openId != null,
  });
  const creating = searchParams.get('new') === '1';
  // Поля нового документа из адреса — по именам полей формы типа: личное
  // дело ведёт с `employee_id`, «Уволить» в реестре сотрудников — ещё и с
  // `kind=dismiss`, должностью и отделом. Чужие параметры не подхватываются.
  const defaults = useMemo(() => {
    const out: Record<string, string> = {};
    if (!creating) return out;
    for (const field of config.fields) {
      const value = searchParams.get(field.name);
      if (value) out[field.name] = value;
    }
    return out;
  }, [creating, config, searchParams]);

  if (!allowed) {
    if (tabs.length > 0 && tabs[0].key !== doc) return <Navigate to={`/hr/${tabs[0].key}`} replace />;
    return (
      <HRLayout title={t('hr.docs.title', 'Кадровые документы')}>
        <p className="rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground">
          {t('hr.docs.noAccess', 'Нет доступа к кадровым документам.')}
        </p>
      </HRLayout>
    );
  }

  const closeDialog = () => {
    if (openId != null) navigate(`/hr/${doc}`);
    else setSearchParams({}, { replace: true });
  };
  const data = list.data;
  const flags = data ?? NO_FLAGS;
  const rows = data?.items ?? [];
  // Оклад — только держателю права «Зарплата и премия» (сервер без права шлёт null).
  const moneyColumn = config.money && !(config.money.salary && !flags.sees_salary) ? config.money : null;
  const stateValue: StateFilter = (filters.state as StateFilter | undefined) ?? 'all';
  const filtered = Boolean(filters.date_from || filters.date_to || filters.kind || filters.registered
    || filters.department_id || filters.state || filters.payroll || query);
  const columns = (config.perEmployee ? 1 : 0) + 3 + (moneyColumn ? 1 : 0) + (config.approvable ? 1 : 0);

  const exportXlsx = async () => {
    setExporting(true);
    try {
      const date = new Date().toLocaleDateString('ru-RU');
      await downloadHrDocs(doc, requestFilters, `${t(config.tabKey, config.tabFallback)} — ${date}.xlsx`);
    } catch (err) {
      reportApiError(err, t('hr.common.unknownError'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <HRLayout
      title={t('hr.docs.title', 'Кадровые документы')}
      subtitle={t('hr.docs.subtitle', 'Приказы, премии и поощрения, взыскания, отпуска и командировки. Согласуемые документы правятся, пока они черновик или на доработке.')}
    >
      <nav className="flex flex-wrap gap-1 rounded-2xl border bg-card p-1.5" aria-label={t('hr.docs.tabsLabel', 'Виды документов')}>
        {tabs.map((tab) => (
          <Link key={tab.key} to={`/hr/${tab.key}`}
            aria-current={tab.key === doc ? 'page' : undefined}
            className={cn('rounded-xl px-3 py-1.5 text-sm transition-colors',
              tab.key === doc ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
            {t(tab.tabKey, tab.tabFallback)}
          </Link>
        ))}
      </nav>

      {/* Состояния и «Новый документ» — одной строкой; действия над отбором
          (журнал, выгрузка) — у поиска, под фильтрами. */}
      {(config.approvable || flags.can_create) && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          {config.approvable && (
            <ToggleGroup type="single" value={stateValue} className="flex-wrap justify-start"
              onValueChange={(v) => {
                if (v) setFilters({ ...filters, state: v === 'all' ? undefined : v as HrDocFilters['state'] });
              }}
              aria-label={t('hr.docs.filterLabel', 'Состояние согласования')}>
              {STATE_FILTERS.map((f) => (
                <ToggleGroupItem key={f.value} value={f.value} size="sm" className="gap-1.5">
                  {t(f.key, f.fallback)}
                  <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">
                    {data?.counts?.[f.value] ?? 0}
                  </span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {flags.can_create && (
            <Button size="sm" className="gap-1.5 self-start sm:ml-auto sm:self-auto"
              onClick={() => setSearchParams({ new: '1' })}>
              <Plus className="h-4 w-4" />{t(config.newKey, config.newFallback)}
            </Button>
          )}
        </div>
      )}

      <HrDocsFilters config={config} filters={filters} onChange={setFilters}
        payrollAvailable={Boolean(data?.payroll_available)} />

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder={t('hr.docs.searchServer', 'Поиск по сотруднику, основанию, регистрационному номеру')}
            aria-label={t('hr.docs.searchServer', 'Поиск по сотруднику, основанию, регистрационному номеру')} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {settings.data?.can_view_journals && (
            <Button asChild size="sm" variant="ghost" className="gap-1.5">
              <Link to={`/hr/registration-journal?journal=${config.journal}`}>
                <BookOpenCheck className="h-4 w-4" aria-hidden />
                {t('hr.docs.journalLink', 'Журнал регистрации')}
              </Link>
            </Button>
          )}
          <Button size="sm" variant="outline" className="gap-1.5" disabled={exporting || !data}
            onClick={() => { void exportXlsx(); }}>
            <FileSpreadsheet className="h-4 w-4" aria-hidden />
            {t('hr.docs.export', 'Выгрузить в Excel')}
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border bg-card">
        {list.isLoading && <Skeleton className="m-4 h-24" />}
        {list.isError && (
          <p className="p-6 text-center text-sm text-destructive">{t('hr.docs.loadError', 'Не удалось загрузить документы')}</p>
        )}
        {data && (
          <Table>
            <TableHeader>
              <TableRow>
                {config.perEmployee && <TableHead>{t('hr.docs.fields.employee', 'Сотрудник')}</TableHead>}
                <TableHead>{t('hr.docs.content', 'Содержание')}</TableHead>
                <TableHead className="hidden whitespace-nowrap md:table-cell">{t('hr.docs.regNumber', 'Рег. №')}</TableHead>
                {moneyColumn && (
                  <TableHead className="text-right">{t(moneyColumn.label, moneyColumn.fallback)}</TableHead>
                )}
                <TableHead className="hidden sm:table-cell">{t('hr.docs.date', 'Дата')}</TableHead>
                {config.approvable && <TableHead>{t('hr.docs.state', 'Согласование')}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={columns} className="py-10 text-center text-muted-foreground">
                    {filtered
                      ? t('hr.docs.emptyFilter', 'В этом отборе документов нет.')
                      : t('hr.docs.empty', 'Документов пока нет.')}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((row) => (
                <TableRow key={row.id} className="cursor-pointer hover:bg-muted/40" onClick={() => navigate(row.url)}>
                  {config.perEmployee && (
                    <TableCell>
                      <Link to={row.url} className="font-medium hover:underline focus-visible:underline"
                        onClick={(e) => e.stopPropagation()}>
                        {row.employee_name ?? String(row.candidate_name ?? '—')}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {[row.personnel_number && t('hr.personnelFile.cover.personnelNumber', 'таб. № {{n}}', { n: row.personnel_number }),
                          row.position_title, row.department_name].filter(Boolean).join(' · ')}
                      </div>
                    </TableCell>
                  )}
                  <TableCell className="text-sm">
                    {config.perEmployee ? config.summary(row) : (
                      <Link to={row.url} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                        {row.title}
                      </Link>
                    )}
                    {!config.perEmployee && <div className="text-xs text-muted-foreground">{config.summary(row)}</div>}
                    {/* На узком экране колонки номера нет — номер здесь. */}
                    {row.registration && (
                      <div className="text-xs text-muted-foreground md:hidden">
                        {t('hr.docs.regShort', '№ {{n}}', { n: row.registration.number })}
                      </div>
                    )}
                    {row.payroll && (
                      <div className={cn('text-xs', row.payroll.status === 'accrued'
                        ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300')}>
                        {row.payroll.status === 'accrued'
                          ? t('hr.docs.payrollRowAccrued', 'бухгалтерия: начислено · {{month}}', { month: row.payroll.month_label })
                          : t('hr.docs.payrollRowHanded', 'бухгалтерия: ждёт начисления · {{month}}', { month: row.payroll.month_label })}
                      </div>
                    )}
                    {/* Ознакомление работников изданного документа (24.11). */}
                    {row.ack && (
                      <div className={cn('text-xs', row.ack.done === row.ack.total
                        ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-300')}>
                        {t('hr.docs.ack.row', 'ознакомлены: {{done}} из {{total}}',
                          { done: row.ack.done, total: row.ack.total })}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap font-mono text-sm md:table-cell">
                    {row.registration ? (
                      <span title={row.registration.label}>{row.registration.number}</span>
                    ) : <span className="text-muted-foreground/60">—</span>}
                  </TableCell>
                  {moneyColumn && (
                    <TableCell className="whitespace-nowrap text-right text-sm tabular-nums">
                      {money(row[moneyColumn.field]) || '—'}
                    </TableCell>
                  )}
                  <TableCell className="hidden text-sm sm:table-cell">{fromIsoDate(row.date) || '—'}</TableCell>
                  {config.approvable && (
                    <TableCell>{row.approval_state && <ApprovalStateBadge state={row.approval_state} />}</TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
            {data.totals.count > 0 && (
              <TableFooter>
                {/* Ячейки — как колонки шапки, с той же видимостью: объединение
                    через скрытую на телефоне колонку «Рег. №» сдвигало сумму. */}
                <TableRow>
                  <TableCell colSpan={config.perEmployee ? 2 : 1} className="text-sm font-semibold">
                    {t('hr.docs.totalCount', 'Итого: {{n}}', { n: data.totals.count })}
                    {config.hasDays && data.totals.days != null && (
                      <span className="ml-2 font-normal text-muted-foreground">
                        {t('hr.docs.totalDays', '{{n}} дн.', { n: data.totals.days })}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="hidden md:table-cell" />
                  {moneyColumn && (
                    <TableCell className="whitespace-nowrap text-right text-sm font-semibold tabular-nums">
                      {money(data.totals[moneyColumn.field])}
                    </TableCell>
                  )}
                  <TableCell className="hidden sm:table-cell" />
                  {config.approvable && <TableCell />}
                </TableRow>
              </TableFooter>
            )}
          </Table>
        )}
        {data?.truncated && (
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            {t('hr.docs.truncated', 'Показаны {{shown}} из {{total}} — сузьте отбор. Итоги посчитаны по всем {{total}}.',
              { shown: rows.length, total: data.total })}
          </p>
        )}
      </div>

      <HrDocDialog
        config={config}
        open={creating || (openId != null && single.data != null)}
        doc={openId != null ? single.data ?? null : null}
        list={flags}
        defaults={defaults}
        payrollRequiresRegistration={settings.data?.payroll_requires_registration ?? true}
        onClose={closeDialog}
        onSaved={(saved) => { if (creating) navigate(saved.url, { replace: true }); }}
      />
    </HRLayout>
  );
};

export default HrDocsPage;
