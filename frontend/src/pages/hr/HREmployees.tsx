import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  IdCard,
  MoreHorizontal,
  Pencil,
  Search,
  Share2,
  Trash2,
  UserMinus,
  UsersRound,
} from 'lucide-react';
import { ShareEmployeeDialog } from '@/components/hr/ShareEmployeeDialog';
import { EmployeeFormDialog } from '@/components/hr/EmployeeFormDialog';
import EmployeeBulkImportDialog from '@/components/hr/EmployeeBulkImportDialog';
import { Employee, relationLabel } from '@/components/hr/employeeCommon';
import {
  deleteEmployee,
  fetchDepartments,
  fetchEmployee,
  fetchEmployeesPage,
  fetchPositions,
  fetchWorkSites,
  type EmployeePlacement,
} from '@/api/hr';
import HRLayout from '@/components/hr/HRLayout';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Pagination, PaginationContent, PaginationItem } from '@/components/ui/pagination';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { errorCode, errorDetail, reportApiError } from '@/lib/apiError';
import { usePermissions } from '@/hooks/usePermissions';

/** Строк на странице реестра. Поиск, отбор и счётчик считает сервер — по всей
 *  компании, а не по загруженной странице (раньше экран брал первые 200 строк
 *  и искал только среди них). */
const EMPLOYEES_PAGE_SIZE = 50;

const STATUS_BADGE: Record<string, { className: string; dot: string }> = {
  active:     { className: 'bg-emerald-500/10 text-emerald-700 border-emerald-300', dot: 'bg-emerald-500' },
  inactive:   { className: 'bg-amber-500/10 text-amber-700 border-amber-300',       dot: 'bg-amber-500' },
  on_leave:   { className: 'bg-amber-500/10 text-amber-700 border-amber-300',       dot: 'bg-amber-500' },
  terminated: { className: 'bg-rose-500/10 text-rose-700 border-rose-300',          dot: 'bg-rose-500' },
  dismissed:  { className: 'bg-rose-500/10 text-rose-700 border-rose-300',          dot: 'bg-rose-500' },
  suspended:  { className: 'bg-zinc-500/10 text-zinc-700 border-zinc-300',          dot: 'bg-zinc-500' },
  pending:    { className: 'bg-sky-500/10 text-sky-700 border-sky-300',             dot: 'bg-sky-500' },
  rejected:   { className: 'bg-rose-500/10 text-rose-700 border-rose-300',          dot: 'bg-rose-500' },
};

/** Отпуск — янтарём, командировка — голубым. */
const ABSENCE_BADGE: Record<'leave' | 'trip', { className: string; dot: string }> = {
  leave: { className: 'bg-amber-500/10 text-amber-700 border-amber-300', dot: 'bg-amber-500' },
  trip: { className: 'bg-sky-500/10 text-sky-700 border-sky-300', dot: 'bg-sky-500' },
};

const initialsOf = (fullName: string, fallback: string) => {
  const parts = (fullName || fallback || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0] + parts[1]![0]).toUpperCase();
};

const formatShortName = (last: string, first: string, patronymic: string): string => {
  const initials = [first, patronymic]
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + '.')
    .join(' ');
  return [last, initials].filter(Boolean).join(' ').trim();
};

const relationId = (value: Employee['position'] | Employee['department']): number | null =>
  value && typeof value === 'object' ? value.id : typeof value === 'number' ? value : null;

/** Новый приказ об увольнении с уже выбранным сотрудником, его должностью и
 *  отделом (`HrDocsPage` заполняет поля формы из адреса). */
const dismissalOrderUrl = (emp: Employee): string => {
  const params = new URLSearchParams({ new: '1', kind: 'dismiss', employee_id: String(emp.id) });
  const positionId = emp.position_id ?? relationId(emp.position);
  const departmentId = emp.department_id ?? relationId(emp.department);
  if (positionId != null) params.set('position_id', String(positionId));
  if (departmentId != null) params.set('department_id', String(departmentId));
  return `/hr/orders?${params.toString()}`;
};

const fullNameOf = (emp: Employee): string =>
  emp.full_name
  || [emp.last_name, emp.first_name, emp.middle_name].filter(Boolean).join(' ')
  || emp.email;

const HREmployees = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Lifted share-dialog state — opened from the row action button. ``null``
  // means closed; a partial Employee carries id + display name only.
  const [shareTarget, setShareTarget] = useState<{ id: number; full_name: string } | null>(null);
  // Права — по узлам реестра через `usePermissions` (задача 10 блока I),
  // теми же узлами и признаками, что проверяет бэкенд на ручках сотрудника
  // (`backend/apps/hr/legacy_roles.py::KEY_TO_NODE`): вход на экран — любой
  // кадровый доступ (модуль `hr` в карте), правка — `hr.employees: edit`,
  // создание и импорт — `hr.employees: create`, удаление — `hr.employees:
  // delete`, импорт из пользователей — ещё и `hr.accounts: view`
  // (USERS_LIST, список учётных записей). «Уволить» ведёт на новый приказ —
  // `hr.orders: create`, как кнопка приказа в личном деле.
  const permissions = usePermissions();
  const hasHrAccess = permissions.atLeast('hr', 'read');
  const canWriteBasic = permissions.can('hr.employees', 'edit');
  const canCreateEmployee = permissions.can('hr.employees', 'create');
  const canDeleteEmployee = permissions.can('hr.employees', 'delete');
  const canListUserOptions = permissions.can('hr.accounts', 'view');
  const canIssueOrder = permissions.can('hr.orders', 'create');
  const levelLoading = permissions.isLoading;
  // Подпись у счётчика — только если область сужена: тогда «Всего» считает
  // не всю компанию, и об этом надо сказать словами, а не уровнем «ADMIN».
  const hrScope = permissions.scope('hr');
  const scopeLabel = !hasHrAccess || !hrScope || hrScope.kind === 'company'
    ? null
    : hrScope.kind === 'department'
      ? t('hr.pages.employees.scope.department', 'только ваш отдел')
      : t('hr.pages.employees.scope.site', 'только ваш объект');

  // Массовый импорт — действие страницы, а не формы: он заводит СРАЗУ много
  // карточек и формой сотрудника не пользуется.
  const [bulkImportOpen, setBulkImportOpen] = useState(false);

  // Справочники нужны диалогу импорта — там выбирают отдел и должность,
  // общие для всей пачки. Ключи те же, что у формы сотрудника, поэтому
  // react-query отдаст уже загруженное, а не сходит в API второй раз.
  const { data: importDepartments } = useQuery({
    queryKey: ['hr-departments'],
    queryFn: fetchDepartments,
    enabled: bulkImportOpen,
  });
  const { data: importPositions } = useQuery({
    queryKey: ['hr-positions'],
    queryFn: fetchPositions,
    enabled: bulkImportOpen,
  });

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  // Где работает (25.11, модуль «Объекты»): вкладки «Все / ЦО / Объекты» и
  // объект — в адресе, чтобы карточка объекта вела сюда ссылкой
  // `?placement=site&site=<id>`.
  const placementParam = searchParams.get('placement');
  const placement: EmployeePlacement | null =
    placementParam === 'office' || placementParam === 'site' ? placementParam : null;
  const siteParam = Number(searchParams.get('site'));
  const siteFilter = placement === 'site' && Number.isFinite(siteParam) && siteParam > 0 ? siteParam : null;
  const setPlacement = (next: EmployeePlacement | null, site: number | null = null) => {
    setPage(1);
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (next) params.set('placement', next); else params.delete('placement');
      if (site != null) params.set('site', String(site)); else params.delete('site');
      return params;
    }, { replace: true });
  };
  // Поиск уходит на сервер не на каждую букву; новый запрос — с первой страницы.
  useEffect(() => {
    const next = search.trim();
    if (next === query) return undefined;
    const timer = window.setTimeout(() => { setQuery(next); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [search, query]);

  const listQuery = {
    page,
    search: query || undefined,
    status: statusFilter === 'all' ? undefined : statusFilter,
    placement: placement ?? undefined,
    site_id: siteFilter ?? undefined,
  };
  const { data, isLoading, isPlaceholderData, error } = useQuery({
    // Префикс `hr-employees` — чтобы правка в форме сотрудника и импорт,
    // сбрасывающие `['hr-employees']`, перечитывали и эту страницу.
    queryKey: ['hr-employees', 'registry', listQuery],
    queryFn: () => fetchEmployeesPage({ ...listQuery, limit: EMPLOYEES_PAGE_SIZE }),
    enabled: hasHrAccess,
    placeholderData: keepPreviousData,
  });
  const employees = data?.items ?? [];
  const total = data?.total ?? 0;
  // Объект — подписью рядом с отделом; названия одним запросом на страницу,
  // а не по строке (в строке сотрудника — только `site_id`).
  const { data: workSites } = useQuery({
    queryKey: ['hr-work-sites'],
    queryFn: fetchWorkSites,
    enabled: hasHrAccess,
  });
  const siteNames = useMemo(
    () => new Map((workSites?.items ?? []).map((site) => [site.id, site.name])),
    [workSites],
  );
  const pages = Math.max(1, data?.pages ?? 1);
  // Удалили последнюю строку последней страницы — уходим на новую последнюю.
  useEffect(() => {
    if (data && data.pages > 0 && page > data.pages) setPage(data.pages);
  }, [data, page]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Employee | null>(null);
  // Отказ сервера «у сотрудника есть кадровые записи» — текстом в диалоге,
  // рядом с кнопкой «Оформить увольнение».
  const [deleteRefusal, setDeleteRefusal] = useState<string | null>(null);
  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteEmployee(id),
    onSuccess: () => {
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ['hr-employees'] });
      queryClient.invalidateQueries({ queryKey: ['hr-employee-users'] });
      queryClient.invalidateQueries({ queryKey: ['hr-quick-stats'] });
    },
    onError: (err) => {
      if (errorCode(err) === 'employee_has_records') {
        setDeleteRefusal(errorDetail(err));
        return;
      }
      reportApiError(err, t('hr.pages.employees.deleteDialog.failed', 'Не удалось удалить карточку'));
    },
  });
  const openDelete = (emp: Employee) => {
    setDeleteRefusal(null);
    setDeleteTarget(emp);
  };

  const startCreate = () => { setEditing(null); setDialogOpen(true); };
  const startEdit = (emp: Employee) => { setEditing(emp); setDialogOpen(true); };

  // Диплинк `/hr/employees?edit=<id>` — им пользуется кнопка «Редактировать»
  // на карточке сотрудника (HREmployeeCard). Сотрудника берём по id, а не со
  // страницы реестра: на текущей странице его может не быть.
  // Параметр снимаем сразу: иначе он остался бы в истории и повторно открывал
  // бы диалог при возврате «назад».
  useEffect(() => {
    const editId = Number(searchParams.get('edit'));
    if (!hasHrAccess || !Number.isFinite(editId) || editId <= 0) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('edit');
      return next;
    }, { replace: true });
    fetchEmployee(editId)
      .then(startEdit)
      .catch((err) => reportApiError(err, t('hr.pages.employees.editNotFound', 'Карточка сотрудника не найдена')));
    // startEdit пересоздаётся каждый рендер и в зависимостях не нужен:
    // эффект должен сработать на появление параметра, а не на ререндер.
  }, [searchParams, setSearchParams, hasHrAccess, t]);

  // Диплинк `/hr/employees?action=new` — им пользуется плитка «Добавить
  // сотрудника» на панели быстрых действий (HRQuickActionsBar); своей кнопки
  // у реестра нет, чтобы на экране не было двух одинаковых. Параметр снимаем
  // сразу, как и `edit`, чтобы возврат «назад» не открывал форму повторно.
  // Проверка права здесь обязательна: ссылку можно набрать руками.
  useEffect(() => {
    if (searchParams.get('action') !== 'new' || !canCreateEmployee) return;
    startCreate();
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('action');
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams, canCreateEmployee]);

  const statusLabels: Record<string, string> = {
    active: t('hr.pages.employees.status.active'),
    on_leave: t('hr.pages.employees.status.onLeave'),
    dismissed: t('hr.pages.employees.status.dismissed'),
    inactive: t('hr.pages.employees.status.inactive', 'Неактивен'),
    terminated: t('hr.pages.employees.status.terminated', 'Уволен'),
    suspended: t('hr.pages.employees.status.suspended', 'Приостановлен'),
    pending: t('hr.pages.employees.status.pending', 'Ожидает'),
    rejected: t('hr.pages.employees.status.rejected', 'Отклонен'),
  };

  if (levelLoading || isLoading) {
    return (
      <HRLayout title={t('hr.pages.employees.title')} subtitle={t('hr.pages.employees.subtitle')}>
        <div className="rounded-2xl border bg-card/70 p-8 text-center">{t('hr.common.loading')}</div>
      </HRLayout>
    );
  }

  if (!hasHrAccess) {
    return (
      <HRLayout title={t('hr.pages.employees.title')} subtitle={t('hr.pages.employees.subtitle')}>
        <div className="rounded-2xl border bg-card/70 p-8 text-center text-muted-foreground">
          {t('hr.common.accessDenied', 'Недостаточно прав для HR-раздела')}
        </div>
      </HRLayout>
    );
  }

  if (error) {
    return (
      <HRLayout title={t('hr.pages.employees.title')} subtitle={t('hr.pages.employees.subtitle')}>
        <div className="rounded-2xl border bg-card/70 p-8 text-center text-red-500">
          <h2 className="text-xl font-semibold mb-2">{t('hr.pages.employees.error')}</h2>
          <p>{(error instanceof Error ? error.message : '') || t('hr.common.unknownError')}</p>
        </div>
      </HRLayout>
    );
  }

  const shownPage = data?.page ?? page;
  const shownFrom = total === 0 ? 0 : (shownPage - 1) * EMPLOYEES_PAGE_SIZE + 1;
  const shownTo = Math.min(shownPage * EMPLOYEES_PAGE_SIZE, total);
  const deleteTargetName = deleteTarget ? fullNameOf(deleteTarget) : '';
  const canDismissDeleteTarget = Boolean(
    deleteTarget && canIssueOrder && deleteTarget.status !== 'terminated',
  );

  return (
    <>
      <HRLayout title={t('hr.pages.employees.title')} subtitle={t('hr.pages.employees.subtitle')}>
        {/* ЦО и объекты — раздельно (25.11): числа — тем же отбором, что
            таблица, но без места работы. Объектов нет (модуль «Задачи»
            выключен) — переключателя нет. */}
        {workSites?.available !== false && (
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              type="single"
              value={placement ?? 'all'}
              className="flex-wrap justify-start"
              aria-label={t('hr.pages.employees.placement.label', 'Где работают')}
              onValueChange={(value) => {
                if (value) setPlacement(value === 'all' ? null : value as EmployeePlacement);
              }}
            >
              {([
                ['all', t('hr.pages.employees.placement.all', 'Все'), data?.placement_counts?.all],
                ['office', t('hr.pages.employees.placement.office', 'ЦО'), data?.placement_counts?.office],
                ['site', t('hr.pages.employees.placement.site', 'Объекты'), data?.placement_counts?.site],
              ] as const).map(([value, label, count]) => (
                <ToggleGroupItem key={value} value={value} size="sm" className="gap-1.5">
                  {label}
                  <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{count ?? 0}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {placement === 'site' && (
              <Select
                value={siteFilter != null ? String(siteFilter) : 'all'}
                onValueChange={(value) => setPlacement('site', value === 'all' ? null : Number(value))}
              >
                <SelectTrigger className="h-9 w-[220px] text-sm"
                  aria-label={t('hr.pages.employees.placement.siteLabel', 'Объект')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('hr.pages.employees.placement.allSites', 'Все объекты')}</SelectItem>
                  {(workSites?.items ?? []).map((site) => (
                    <SelectItem key={site.id} value={String(site.id)}>
                      {site.region ? `${site.name} (${site.region})` : site.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              {/* Не поле входа: без этих атрибутов менеджеры паролей (по слову
                  «email» в подсказке) ставили в поле свой значок поверх текста
                  и предлагали подставить логин. */}
              <Input
                type="search"
                name="hr-employees-search"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                aria-label={t('hr.pages.employees.searchPlaceholder', 'Поиск по ФИО, email, телефону, должности…')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('hr.pages.employees.searchPlaceholder', 'Поиск по ФИО, email, телефону, должности…')}
                className="pl-8 h-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={(value) => { setStatusFilter(value); setPage(1); }}>
              <SelectTrigger className="h-9 w-[160px] text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('hr.pages.employees.filters.allStatuses', 'Все статусы')}</SelectItem>
                <SelectItem value="active">{t('hr.pages.employees.status.active')}</SelectItem>
                <SelectItem value="inactive">{t('hr.pages.employees.status.inactive', 'Неактивен')}</SelectItem>
                <SelectItem value="terminated">{t('hr.pages.employees.status.terminated', 'Уволен')}</SelectItem>
              </SelectContent>
            </Select>
            <div className="text-xs text-muted-foreground whitespace-nowrap" data-testid="employees-total">
              {t('hr.common.total')}: {total}
              {scopeLabel && <span> · {scopeLabel}</span>}
            </div>
          </div>
          {canCreateEmployee && canListUserOptions && (
            <Button
              variant="outline"
              className="h-9 gap-2 rounded-xl font-semibold shrink-0"
              onClick={() => setBulkImportOpen(true)}
            >
              <UsersRound className="h-4 w-4" />
              {t('hr.pages.employees.import.open', 'Импорт из пользователей')}
            </Button>
          )}
        </div>

        <div className={cn(
          'bg-card rounded-3xl border shadow-2xs overflow-hidden transition-opacity',
          isPlaceholderData && 'opacity-60',
        )}>
          <Table className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-[220px]">{t('hr.pages.employees.table.employee', 'Сотрудник')}</TableHead>
                <TableHead className="min-w-[200px]">{t('hr.pages.employees.table.position')}</TableHead>
                <TableHead className="hidden lg:table-cell whitespace-nowrap">{t('hr.pages.employees.table.phone')}</TableHead>
                <TableHead className="min-w-[130px]">{t('hr.pages.employees.table.status')}</TableHead>
                <TableHead className="hidden xl:table-cell w-[110px]">{t('hr.pages.employees.table.hired')}</TableHead>
                <TableHead className="w-[100px] text-right">{t('hr.pages.employees.table.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {employees.map((emp) => {
                let lastName = emp.last_name || '';
                let firstName = emp.first_name || '';
                let patronymic = emp.middle_name || '';
                if (!lastName && !firstName && emp.full_name) {
                  const parts = emp.full_name.trim().split(/\s+/);
                  lastName = parts[0] || '';
                  firstName = parts[1] || '';
                  patronymic = parts.slice(2).join(' ');
                }
                const fullName = fullNameOf(emp);
                const shortName = formatShortName(lastName, firstName, patronymic) || fullName;

                const positionTitle =
                  relationLabel(emp.position, 'title') || emp.position_title || '';
                const departmentName =
                  relationLabel(emp.department, 'name') || emp.department_name || '';
                const siteName = emp.site_id != null ? siteNames.get(emp.site_id) : undefined;
                const placeLabel = [departmentName, siteName].filter(Boolean).join(' · ');
                const hiredAt = emp.hire_date || emp.date_hired || null;
                const statusKey = emp.status || 'active';
                const badge = STATUS_BADGE[statusKey] ?? STATUS_BADGE.active!;
                const canDismiss = canIssueOrder && statusKey !== 'terminated';

                return (
                  <TableRow
                    key={emp.id}
                    className="cursor-pointer hover:bg-muted/40"
                    onClick={() => navigate(`/hr/employees/${emp.id}`)}
                  >
                    <TableCell className="py-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar className="h-9 w-9 shrink-0">
                          {emp.avatar_url && <AvatarImage src={emp.avatar_url} alt={fullName} />}
                          <AvatarFallback className="text-xs">{initialsOf(fullName, emp.email)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="truncate font-medium" title={fullName}>{shortName || '—'}</div>
                          <div className="truncate text-xs text-muted-foreground" title={emp.email}>{emp.email}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="py-2">
                      <div className="min-w-0">
                        <div className="truncate" title={positionTitle}>{positionTitle || '—'}</div>
                        <div className="truncate text-xs text-muted-foreground" title={placeLabel}>
                          {placeLabel || '—'}
                        </div>
                      </div>
                    </TableCell>
                    {/* Номер — одной строкой: в узкой колонке он ломался на три,
                        и каждая строка реестра становилась втрое выше. */}
                    <TableCell className="hidden lg:table-cell py-2 whitespace-nowrap text-muted-foreground">
                      {emp.phone || '—'}
                    </TableCell>
                    <TableCell className="py-2">
                      {/* Работающий, но сейчас в отпуске или командировке по
                          утверждённому документу (24.11) — вместо «Активен»;
                          подпись — от сервера. */}
                      {emp.absence && statusKey === 'active' ? (
                        <span
                          className={cn(
                            'inline-flex max-w-[15rem] items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
                            ABSENCE_BADGE[emp.absence.kind].className,
                          )}
                          title={emp.absence.label}
                        >
                          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', ABSENCE_BADGE[emp.absence.kind].dot)} />
                          <span className="truncate">{emp.absence.label}</span>
                        </span>
                      ) : (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
                            badge.className,
                          )}
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', badge.dot)} />
                          {statusLabels[statusKey] || statusKey}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden xl:table-cell py-2 text-muted-foreground">
                      {hiredAt ? new Date(hiredAt).toLocaleDateString() : '—'}
                    </TableCell>
                    <TableCell className="py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 w-8 p-0"
                          title={t('hr.pages.employees.openCard', 'Открыть карточку')}
                          onClick={() => navigate(`/hr/employees/${emp.id}`)}
                        >
                          <IdCard className="h-4 w-4" />
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 w-8 p-0"
                              title={t('hr.common.more', 'Ещё')}
                              aria-label={t('hr.common.more', 'Ещё')}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-60">
                            <DropdownMenuItem
                              onClick={() =>
                                setShareTarget({
                                  id: emp.id,
                                  full_name: fullName,
                                })
                              }
                            >
                              <Share2 className="mr-2 h-4 w-4" />
                              {t('hr.pages.employees.actions.share', 'Поделиться')}
                            </DropdownMenuItem>
                            {canWriteBasic && (
                              <DropdownMenuItem onClick={() => startEdit(emp)}>
                                <Pencil className="mr-2 h-4 w-4" />
                                {t('hr.common.edit')}
                              </DropdownMenuItem>
                            )}
                            {canDismiss && (
                              <DropdownMenuItem onClick={() => navigate(dismissalOrderUrl(emp))}>
                                <UserMinus className="mr-2 h-4 w-4" />
                                {t('hr.pages.employees.actions.dismiss', 'Уволить')}
                              </DropdownMenuItem>
                            )}
                            {canDeleteEmployee && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  className="text-destructive focus:text-destructive"
                                  onClick={() => openDelete(emp)}
                                >
                                  <Trash2 className="mr-2 h-4 w-4" />
                                  {t('hr.pages.employees.actions.deleteMistaken', 'Удалить ошибочную карточку')}
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {employees.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {t('hr.pages.employees.empty', 'Нет сотрудников по выбранным условиям')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
            <span>
              {t('hr.pages.employees.pager.shown', 'Показано {{from}}–{{to}} из {{total}}', {
                from: shownFrom, to: shownTo, total,
              })}
            </span>
            {pages > 1 && (
              <Pagination className="mx-0 w-auto">
                <PaginationContent>
                  <PaginationItem>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage(page - 1)}
                      aria-label={t('hr.pages.employees.pager.prev', 'Предыдущая страница')}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                  </PaginationItem>
                  <PaginationItem>
                    <span className="px-2">
                      {t('hr.pages.employees.pager.pageOf', 'Страница {{page}} из {{pages}}', {
                        page: Math.min(page, pages), pages,
                      })}
                    </span>
                  </PaginationItem>
                  <PaginationItem>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={page >= pages}
                      onClick={() => setPage(page + 1)}
                      aria-label={t('hr.pages.employees.pager.next', 'Следующая страница')}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            )}
          </div>
        )}
      </HRLayout>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open && !deleteMutation.isPending) setDeleteTarget(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('hr.pages.employees.deleteDialog.title', 'Удалить ошибочную карточку?')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'hr.pages.employees.deleteDialog.description',
                'Карточка «{{name}}». Удалить можно только карточку, заведённую по ошибке, — без договора, приказов и документов. Если сотрудник уже не работает, оформите увольнение приказом.',
                { name: deleteTargetName },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteRefusal && (
            <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {deleteRefusal}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>{t('hr.common.cancel', 'Отмена')}</AlertDialogCancel>
            {canDismissDeleteTarget && deleteTarget && (
              <Button variant="outline" onClick={() => navigate(dismissalOrderUrl(deleteTarget))}>
                <UserMinus className="mr-2 h-4 w-4" />
                {t('hr.pages.employees.deleteDialog.dismiss', 'Оформить увольнение')}
              </Button>
            )}
            {!deleteRefusal && (
              <Button
                variant="destructive"
                disabled={deleteMutation.isPending || !deleteTarget}
                onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
              >
                {t('hr.pages.employees.deleteDialog.confirm', 'Удалить')}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ShareEmployeeDialog
        open={shareTarget !== null}
        employee={shareTarget}
        onClose={() => setShareTarget(null)}
      />

      <EmployeeFormDialog
        open={dialogOpen}
        employee={editing}
        onOpenChange={(next) => {
          setDialogOpen(next);
          if (!next) setEditing(null);
        }}
      />

      <EmployeeBulkImportDialog
        open={bulkImportOpen}
        onOpenChange={setBulkImportOpen}
        departments={importDepartments ?? []}
        positions={importPositions ?? []}
      />
    </>
  );
};

export default HREmployees;
