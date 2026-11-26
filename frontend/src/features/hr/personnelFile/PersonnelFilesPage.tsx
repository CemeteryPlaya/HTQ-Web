/**
 * «Личные дела» — реестр дел компании (`/hr/personnel-files`, пункт меню
 * кадров). Строка — сотрудник: номер дела, полнота (сколько документов есть и
 * сколько не хватает — считает сервер по правилам чек-листа), дата открытия,
 * статус. Клик ведёт на вкладку «Личное дело» карточки сотрудника.
 *
 * Фильтры — кнопками с числами: по ним кадровик сразу видит, сколько дел
 * требуют внимания. «Не хватает документов» сортирует по числу недостающих.
 *
 * Права — узел `hr.personnel_file: view`; выборку режет сервер по области
 * кадровика (свой отдел или вся компания). Уволенные остаются в реестре: их
 * дела хранятся 75 лет (или постоянно).
 *
 * Этап 5 — путь дела после увольнения: «К закрытию» (уволен, дело не
 * закрыто), «К передаче в архив» (закрыто больше года назад — на этот фильтр
 * ведёт утренняя сводка, `?filter=archive_due`), «В архиве». «Журнал учёта» —
 * журнал учёта личных дел в xlsx по той же области.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FileSpreadsheet, Search, Settings2 } from 'lucide-react';

import {
  PERSONNEL_FILES_KEY, downloadPersonnelFilesJournal, fetchPersonnelFiles, type PersonnelFileRow,
} from '@/api/personnelFile';
import HRLayout from '@/components/hr/HRLayout';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

type Filter = 'active' | 'missing' | 'complete' | 'dismissed' | 'to_close' | 'archive_due'
  | 'archived' | 'all';

/** Фильтры, число в которых — повод действовать: подсвечены, когда не ноль. */
const ALERT: Partial<Record<Filter, string>> = {
  missing: 'bg-red-500/15 text-red-700 dark:text-red-300',
  archive_due: 'bg-amber-500/20 text-amber-800 dark:text-amber-300',
};

const FILTERS: { value: Filter; key: string; fallback: string; test: (r: PersonnelFileRow) => boolean }[] = [
  { value: 'active', key: 'hr.personnelFile.registry.filterActive', fallback: 'Работающие', test: (r) => !r.dismissed },
  { value: 'missing', key: 'hr.personnelFile.registry.filterMissing', fallback: 'Не хватает документов', test: (r) => !r.dismissed && r.missing > 0 },
  { value: 'complete', key: 'hr.personnelFile.registry.filterComplete', fallback: 'Комплект', test: (r) => !r.dismissed && r.missing === 0 },
  { value: 'dismissed', key: 'hr.personnelFile.registry.filterDismissed', fallback: 'Уволенные', test: (r) => r.dismissed },
  { value: 'to_close', key: 'hr.personnelFile.registry.filterToClose', fallback: 'К закрытию', test: (r) => r.archive_state === 'to_close' },
  { value: 'archive_due', key: 'hr.personnelFile.registry.filterArchiveDue', fallback: 'К передаче в архив', test: (r) => r.archive_due },
  { value: 'archived', key: 'hr.personnelFile.registry.filterArchived', fallback: 'В архиве', test: (r) => r.archive_state === 'archived' },
  { value: 'all', key: 'hr.personnelFile.registry.filterAll', fallback: 'Все', test: () => true },
];

const isFilter = (value: string | null): value is Filter =>
  FILTERS.some((f) => f.value === value);

/** Где работает: центральный офис (объект не указан) или объект. */
type Placement = 'all' | 'office' | 'site';

const PLACEMENTS: { value: Placement; key: string; fallback: string }[] = [
  { value: 'all', key: 'hr.pages.employees.placement.all', fallback: 'Все' },
  { value: 'office', key: 'hr.pages.employees.placement.office', fallback: 'ЦО' },
  { value: 'site', key: 'hr.pages.employees.placement.site', fallback: 'Объекты' },
];

function Completeness({ row }: { row: PersonnelFileRow }) {
  const { t } = useTranslation();
  const total = row.present + row.missing;
  const pct = total === 0 ? 100 : Math.round((row.present / total) * 100);
  return (
    <div className="flex min-w-28 items-center gap-2 sm:min-w-36">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className={cn('h-full rounded-full', row.missing === 0 ? 'bg-emerald-500' : 'bg-primary')}
          style={{ width: `${pct}%` }} />
      </div>
      <span className={cn('whitespace-nowrap text-xs tabular-nums',
        row.missing > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400')}>
        {row.missing > 0
          ? t('hr.personnelFile.registry.lacks', 'нет {{n}}', { n: row.missing })
          : t('hr.personnelFile.registry.complete', 'Комплект')}
      </span>
    </div>
  );
}

const PersonnelFilesPage = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const permissions = usePermissions();
  // Фильтр — в адресе: на «К передаче в архив» ведёт ссылка утренней сводки.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('filter');
  const filter: Filter = isFilter(wanted) ? wanted : 'active';
  const setFilter = (value: Filter) => {
    const next = new URLSearchParams(params);
    if (value === 'active') next.delete('filter'); else next.set('filter', value);
    setParams(next, { replace: true });
  };
  const [search, setSearch] = useState('');
  const [journalBusy, setJournalBusy] = useState(false);
  const downloadJournal = async () => {
    setJournalBusy(true);
    try {
      await downloadPersonnelFilesJournal(
        `${t('hr.personnelFile.registry.journalFile', 'Журнал учёта личных дел')}.xlsx`);
    } catch (err) {
      reportApiError(err, t('hr.common.unknownError'));
    } finally {
      setJournalBusy(false);
    }
  };
  const query = useQuery({ queryKey: PERSONNEL_FILES_KEY, queryFn: fetchPersonnelFiles });
  const all = useMemo(() => query.data ?? [], [query.data]);

  // Где работает (25.11): «Все / ЦО / Объекты» и объект — тоже в адресе, как
  // в реестре «Сотрудники» (`?placement=site&site=<id>`).
  const placementParam = params.get('placement');
  const placement: Placement = placementParam === 'office' || placementParam === 'site' ? placementParam : 'all';
  const siteParam = Number(params.get('site'));
  const siteFilter = placement === 'site' && Number.isFinite(siteParam) && siteParam > 0 ? siteParam : null;
  const setPlacement = (value: Placement, site: number | null = null) => {
    const next = new URLSearchParams(params);
    if (value === 'all') next.delete('placement'); else next.set('placement', value);
    if (site != null) next.set('site', String(site)); else next.delete('site');
    setParams(next, { replace: true });
  };
  const placementTest = (row: PersonnelFileRow, value: Placement = placement): boolean => {
    if (value === 'office') return row.site_id == null;
    if (value === 'site') return row.site_id != null && (siteFilter == null || row.site_id === siteFilter);
    return true;
  };
  const statusTest = FILTERS.find((f) => f.value === filter)?.test ?? (() => true);
  // Объекты для выбора — из самих дел: без лишнего запроса к справочнику.
  const sites = useMemo(() => {
    const seen = new Map<number, string>();
    all.forEach((row) => { if (row.site_id != null) seen.set(row.site_id, row.site_name ?? `#${row.site_id}`); });
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru'));
  }, [all]);

  // Числа каждого переключателя — с учётом другого, но не своего.
  const counts = Object.fromEntries(FILTERS.map((f) => [
    f.value, all.filter((row) => f.test(row) && placementTest(row)).length,
  ])) as Record<Filter, number>;
  const placementCounts = Object.fromEntries((['all', 'office', 'site'] as Placement[]).map((p) => [
    p, all.filter((row) => statusTest(row) && (p === 'site'
      ? row.site_id != null : placementTest(row, p))).length,
  ])) as Record<Placement, number>;

  const needle = search.trim().toLowerCase();
  const found = all.filter((row) => statusTest(row) && placementTest(row) && (!needle || [
    row.full_name, row.number, row.personnel_number, row.position_title, row.department_name,
    row.site_name,
  ].filter(Boolean).join(' ').toLowerCase().includes(needle)));
  const rows = filter === 'missing' ? [...found].sort((a, b) => b.missing - a.missing) : found;

  const open = (row: PersonnelFileRow) => navigate(`/hr/employees/${row.employee_id}?tab=personnel-file`);
  const statusText = (row: PersonnelFileRow) => (row.dismissed
    ? t('hr.personnelFile.registry.dismissed', 'Уволен {{date}}', { date: fromIsoDate(row.termination_date) || '' })
    : t('hr.personnelFile.registry.active', 'Работает'));
  /** Где дело после увольнения — вторая строка статуса. */
  const archiveText = (row: PersonnelFileRow): { text: string; alert: boolean } | null => {
    if (row.archive_state === 'to_close') {
      return { text: t('hr.personnelFile.registry.notClosed', 'дело не закрыто'), alert: false };
    }
    if (row.archive_state === 'closed') {
      return {
        text: row.archive_due
          ? t('hr.personnelFile.registry.closedDue', 'закрыто {{date}} — пора в архив', { date: fromIsoDate(row.closed_at) })
          : t('hr.personnelFile.registry.closedOn', 'закрыто {{date}}', { date: fromIsoDate(row.closed_at) }),
        alert: row.archive_due,
      };
    }
    if (row.archive_state === 'archived') {
      return {
        text: t('hr.personnelFile.registry.archivedOn', 'в архиве с {{date}}', { date: fromIsoDate(row.handed_to_archive_at) }),
        alert: false,
      };
    }
    return null;
  };

  return (
    <HRLayout
      title={t('hr.personnelFile.registry.title', 'Личные дела')}
      subtitle={t('hr.personnelFile.registry.subtitle',
        'Дела сотрудников: номер, полнота документов, статус. Нажмите на строку, чтобы открыть дело.')}
    >
      <div>
        <ToggleGroup
          type="single"
          value={filter}
          onValueChange={(v) => { if (v) setFilter(v as Filter); }}
          className="flex-wrap justify-start"
          aria-label={t('hr.personnelFile.registry.filterLabel', 'Какие дела показать')}
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} size="sm" className="gap-1.5">
              {t(f.key, f.fallback)}
              <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums',
                ALERT[f.value] && counts[f.value] > 0 ? ALERT[f.value] : 'bg-muted')}>
                {counts[f.value]}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {/* ЦО и объекты — раздельно (25.11). Объектов ни у кого нет — переключателя нет. */}
      {sites.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            value={placement}
            onValueChange={(v) => { if (v) setPlacement(v as Placement); }}
            className="flex-wrap justify-start"
            aria-label={t('hr.pages.employees.placement.label', 'Где работают')}
          >
            {PLACEMENTS.map((p) => (
              <ToggleGroupItem key={p.value} value={p.value} size="sm" className="gap-1.5">
                {t(p.key, p.fallback)}
                <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{placementCounts[p.value]}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {placement === 'site' && (
            <select
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={siteFilter != null ? String(siteFilter) : ''}
              aria-label={t('hr.pages.employees.placement.siteLabel', 'Объект')}
              onChange={(e) => setPlacement('site', e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">{t('hr.pages.employees.placement.allSites', 'Все объекты')}</option>
              {sites.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
        </div>
      )}

      {/* Восемь фильтров занимают свою строку; поиск и действия — следующую. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('hr.personnelFile.registry.search', 'Поиск по ФИО, номеру дела, табельному номеру, должности')}
            aria-label={t('hr.personnelFile.registry.search', 'Поиск по ФИО, номеру дела, табельному номеру, должности')}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" className="gap-1.5" disabled={journalBusy}
            onClick={() => { void downloadJournal(); }}>
            <FileSpreadsheet className="h-4 w-4" aria-hidden />
            {t('hr.personnelFile.registry.journal', 'Журнал учёта')}
          </Button>
          {permissions.can('hr.personnel_file', 'edit') && (
            <Button asChild size="sm" variant="ghost" className="gap-1.5">
              <Link to="/hr/personnel-file/settings">
                <Settings2 className="h-4 w-4" />
                {t('hr.personnelFile.settingsLink', 'Состав дела в компании')}
              </Link>
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border bg-card">
        {query.isLoading && <Skeleton className="m-4 h-24" />}
        {query.isError && (
          <p className="p-6 text-center text-sm text-destructive">
            {t('hr.personnelFile.registry.loadError', 'Не удалось загрузить реестр личных дел')}
          </p>
        )}
        {query.data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('hr.personnelFile.registry.employee', 'Сотрудник')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('hr.personnelFile.number', 'Номер дела')}</TableHead>
                <TableHead>{t('hr.personnelFile.cover.completeness', 'Полнота дела')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('hr.personnelFile.registry.opened', 'Открыто')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('hr.personnelFile.cover.storage', 'Срок хранения')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('hr.personnelFile.registry.status', 'Статус')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                    {filter === 'missing'
                      ? t('hr.personnelFile.registry.emptyMissing', 'У работающих сотрудников все требуемые документы на месте.')
                      : filter === 'archive_due'
                        ? t('hr.personnelFile.registry.emptyArchiveDue', 'Дел, которые пора передать в архив, нет: закрытое дело ждёт год в отделе кадров.')
                        : t('hr.personnelFile.registry.empty', 'Дел не найдено')}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((row) => (
                <TableRow
                  key={row.employee_id}
                  className="cursor-pointer hover:bg-muted/40"
                  onClick={() => open(row)}
                >
                  <TableCell>
                    {/* Ссылка — для клавиатуры и «открыть в новой вкладке»;
                        клик по строке — для мыши. */}
                    <Link to={`/hr/employees/${row.employee_id}?tab=personnel-file`}
                      className="font-medium hover:underline focus-visible:underline"
                      onClick={(e) => e.stopPropagation()}>
                      {row.full_name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {[
                        row.personnel_number && t('hr.personnelFile.cover.personnelNumber', 'таб. № {{n}}', { n: row.personnel_number }),
                        row.position_title, row.department_name, row.site_name,
                      ].filter(Boolean).join(' · ') || '—'}
                    </div>
                    {/* На телефоне колонок номера и статуса нет — они здесь. */}
                    {(row.number || row.dismissed) && (
                      <div className="mt-0.5 text-xs text-muted-foreground sm:hidden">
                        {[row.number && t('hr.personnelFile.registry.numberShort', '№ {{n}}', { n: row.number }),
                          row.dismissed && statusText(row), archiveText(row)?.text].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className={cn('hidden font-mono text-sm sm:table-cell', !row.number && 'text-muted-foreground/60')}>
                    {row.number || '—'}
                  </TableCell>
                  <TableCell><Completeness row={row} /></TableCell>
                  <TableCell className="hidden text-sm md:table-cell">{fromIsoDate(row.opened_at) || '—'}</TableCell>
                  <TableCell className="hidden text-sm lg:table-cell">
                    {row.storage_permanent
                      ? t('hr.personnelFile.cover.permanent', 'Постоянно')
                      : t('hr.personnelFile.cover.years75', '75 лет')}
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">
                    {statusText(row)}
                    {archiveText(row) && (
                      <div className={cn('text-xs', archiveText(row)?.alert
                        ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
                        {archiveText(row)?.text}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </HRLayout>
  );
};

export default PersonnelFilesPage;
