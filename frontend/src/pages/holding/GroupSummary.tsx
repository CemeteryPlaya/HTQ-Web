/**
 * Сводка группы (блок H, задача 5; H-08 — блоки независимы).
 *
 * Сводит три ручки-читателя: `hr/v1/holding/headcount` (численность и штат),
 * `tasks/v1/holding/projects` (работы) и — своим разделом —
 * `bpp/v1/holding/summary` (БЗО, `BppGroupSection`).
 *
 * **Каждый блок отвечает за себя.** Раньше 403 или 503 любой из двух ручек
 * закрывали весь экран: ФД и ГД (у них нет `tasks:admin`) видели одно слово
 * «Forbidden» и не видели ни численности, ни своего раздела БЗО, хотя обе эти
 * ручки отвечали 200 (H-08). Теперь:
 *
 * - нет права на блок по `/access/v1/me` — запрос не уходит, блока нет
 *   (иначе каждый посетитель получал бы 403 и попытку обновить токен);
 * - сервер всё же ответил 403 (не тот поддомен) — короткая строка «нет
 *   доступа к разделу» на месте блока;
 * - 503 (сводки пересобираются) и прочие сбои — строка с кнопкой «Повторить»;
 * - остальные блоки рисуются как обычно.
 *
 * Таблица по компаниям — общая для численности и работ, но колонки каждого
 * домена появляются только когда его ручка ответила: прочерк в колонке
 * значит «у компании нет строк в этом домене», а не «ручка не ответила».
 * Соединяем по `company_slug`: списки компаний у ручек могут не совпадать.
 */
import { useMemo } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  AlertTriangle, Building2, CheckSquare, Clock3, ShieldAlert, Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { holdingApi } from '@/api/holding';
import { BackToProfile } from '@/components/BackToProfile';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { usePermissions } from '@/hooks/usePermissions';
import { errorStatus, explainedDetail } from '@/lib/apiError';
import { BppGroupSection } from '@/features/bpp/holding/BppGroupSection';

const DASH = '—';

function formatNumber(value: number | null): string {
  if (value === null) return DASH;
  return new Intl.NumberFormat('ru-RU').format(value);
}

function formatDate(value: string | null): string {
  if (!value) return DASH;
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return DASH;
  return new Intl.DateTimeFormat('ru-RU').format(parsed);
}

interface MergedRow {
  slug: string;
  name: string;
  employeesActive: number | null;
  employeesTotal: number | null;
  staffingHeadcount: number | null;
  staffingPayrollFund: number | null;
  projectsActive: number | null;
  sitesActive: number | null;
  tasksOpen: number | null;
  tasksOverdue: number | null;
  reportsLastDate: string | null;
}

function emptyRow(slug: string, name: string): MergedRow {
  return {
    slug, name,
    employeesActive: null, employeesTotal: null, staffingHeadcount: null, staffingPayrollFund: null,
    projectsActive: null, sitesActive: null, tasksOpen: null, tasksOverdue: null, reportsLastDate: null,
  };
}

interface TileProps {
  icon: typeof Users;
  title: string;
  value: string;
  hint: string;
}

function Tile({ icon: Icon, title, value, hint }: TileProps) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardDescription className="flex items-center gap-2">
          <Icon className="h-4 w-4" />
          {title}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );
}

type BlockState = 'off' | 'loading' | 'ok' | 'forbidden' | 'unavailable' | 'error';

function blockState(enabled: boolean, query: UseQueryResult<unknown>): BlockState {
  if (!enabled) return 'off';
  if (query.isLoading) return 'loading';
  if (query.error) {
    const status = errorStatus(query.error);
    if (status === 403 || status === 404) return 'forbidden';
    if (status === 503) return 'unavailable';
    return 'error';
  }
  return query.data ? 'ok' : 'error';
}

interface BlockNoticeProps {
  /** `hr` или `tasks` — часть data-testid. */
  source: string;
  /** Название раздела в кавычках «…». */
  section: string;
  state: BlockState;
  error: unknown;
  onRetry: () => void;
}

/** Строка на месте блока, который не удалось показать. */
function BlockNotice({ source, section, state, error, onRetry }: BlockNoticeProps) {
  const { t } = useTranslation();
  if (state === 'forbidden') {
    // Текст сервера — только если он написан для человека: «Сводка по группе
    // доступна только на поддомене холдинга». Метки сторожей прав
    // («Forbidden», «Missing permission: …») `explainedDetail` пропускает —
    // именно голое «Forbidden» и было на экране ФД (H-08), — поэтому берём
    // только фразы на кириллице.
    const raw = explainedDetail(error);
    const detail = raw && /[а-яё]/i.test(raw) ? raw : null;
    return (
      <div data-testid={`holding-${source}-forbidden`}
        className="flex items-start gap-3 rounded-lg border border-amber-300/70 bg-amber-50/70 px-4 py-3 text-sm dark:border-amber-800/70 dark:bg-amber-950/30">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        <p>
          {t('holding.blocks.forbidden', 'Нет доступа к разделу «{{section}}».', { section })}
          {detail ? ` ${detail}` : ''}
        </p>
      </div>
    );
  }
  const unavailable = state === 'unavailable';
  return (
    <div data-testid={`holding-${source}-${unavailable ? 'unavailable' : 'error'}`}
      className={unavailable
        ? 'flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground'
        : 'flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive'}>
      {unavailable
        ? <Clock3 className="h-4 w-4 shrink-0" />
        : <AlertTriangle className="h-4 w-4 shrink-0" />}
      <p className="flex-1">
        {unavailable
          ? t('holding.blocks.unavailable',
            'Раздел «{{section}}» сейчас недоступен: сводки холдинга пересобираются. Повторите через несколько минут.',
            { section })
          : t('holding.blocks.error', 'Не удалось загрузить раздел «{{section}}».', { section })}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t('common.retry', 'Повторить')}
      </Button>
    </div>
  );
}

const GroupSummary = () => {
  const { t } = useTranslation();
  const permissions = usePermissions();
  // Те же уровни, что у гейтов ручек на сервере: численность — `hr:read`,
  // работы — `tasks:admin` (у `employee-basic` модуль tasks — `write`).
  const canHeadcount = permissions.atLeast('hr', 'read');
  const canProjects = permissions.atLeast('tasks', 'admin');

  const headcountQuery = useQuery({
    queryKey: ['holding', 'headcount'],
    queryFn: async () => (await holdingApi.headcount()).data,
    enabled: canHeadcount,
    // 403 (не с поддомена холдинга) и 503 (сводки пересобираются) —
    // детерминированные ответы, три повтора с задержкой их не лечат и
    // только держат пользователя на скелете дольше, чем нужно. Повтор —
    // кнопкой на блоке.
    retry: false,
  });
  const projectsQuery = useQuery({
    queryKey: ['holding', 'projects'],
    queryFn: async () => (await holdingApi.projects()).data,
    enabled: canProjects,
    retry: false,
  });

  const hrState = blockState(canHeadcount, headcountQuery);
  const tasksState = blockState(canProjects, projectsQuery);
  const hrOk = hrState === 'ok';
  const tasksOk = tasksState === 'ok';
  const isLoading = hrState === 'loading' || tasksState === 'loading';

  const hrSection = t('holding.sections.headcount', 'Численность и штат');
  const tasksSection = t('holding.sections.projects', 'Работы по проектам');

  const rows = useMemo<MergedRow[]>(() => {
    const bySlug = new Map<string, MergedRow>();
    for (const row of (hrOk ? headcountQuery.data?.companies : undefined) ?? []) {
      const merged = bySlug.get(row.company_slug) ?? emptyRow(row.company_slug, row.company_name);
      merged.employeesActive = row.employees_active;
      merged.employeesTotal = row.employees_total;
      merged.staffingHeadcount = row.staffing_headcount;
      merged.staffingPayrollFund = row.staffing_payroll_fund;
      bySlug.set(row.company_slug, merged);
    }
    for (const row of (tasksOk ? projectsQuery.data?.companies : undefined) ?? []) {
      const merged = bySlug.get(row.company_slug) ?? emptyRow(row.company_slug, row.company_name);
      merged.projectsActive = row.projects_active;
      merged.sitesActive = row.sites_active;
      merged.tasksOpen = row.tasks_open;
      merged.tasksOverdue = row.tasks_overdue;
      merged.reportsLastDate = row.reports_last_date;
      bySlug.set(row.company_slug, merged);
    }
    return [...bySlug.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [hrOk, tasksOk, headcountQuery.data, projectsQuery.data]);

  const headcountTotals = hrOk ? headcountQuery.data?.totals ?? null : null;
  const projectsTotals = tasksOk ? projectsQuery.data?.totals ?? null : null;
  const columnCount = 1 + (hrOk ? 3 : 0) + (tasksOk ? 5 : 0);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className="container mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-8">
        <BackToProfile />
        <div>
          <h1 className="text-2xl font-bold">{t('holding.title', 'Сводка группы')}</h1>
          <p className="text-sm text-muted-foreground">
            {t('holding.subtitle',
              'Численность, работы, бюджеты и оплаты по всем действующим компаниям группы — в той части, к которой у вас есть доступ.')}
          </p>
        </div>

        {isLoading ? (
          <div data-testid="holding-summary-skeleton" className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2">
              {[0, 1].map((i) => (
                <Card key={i}>
                  <CardHeader className="pb-3"><Skeleton className="h-4 w-24" /></CardHeader>
                  <CardContent><Skeleton className="h-8 w-16" /></CardContent>
                </Card>
              ))}
            </div>
            <Skeleton className="h-64 w-full rounded-xl" />
          </div>
        ) : (
          <>
            {hrState !== 'off' && !hrOk && (
              <BlockNotice source="hr" section={hrSection} state={hrState}
                error={headcountQuery.error} onRetry={() => { void headcountQuery.refetch(); }} />
            )}
            {tasksState !== 'off' && !tasksOk && (
              <BlockNotice source="tasks" section={tasksSection} state={tasksState}
                error={projectsQuery.error} onRetry={() => { void projectsQuery.refetch(); }} />
            )}

            {(hrOk || tasksOk) && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  {hrOk && (
                    <Tile icon={Users} title={t('holding.tiles.headcount', 'Численность')}
                      value={formatNumber(headcountTotals?.employees_active ?? null)}
                      hint={t('holding.tiles.headcountHint', 'действующих сотрудников по группе')} />
                  )}
                  {tasksOk && (
                    <Tile icon={CheckSquare} title={t('holding.tiles.projects', 'Работы')}
                      value={formatNumber(projectsTotals?.projects_active ?? null)}
                      hint={t('holding.tiles.projectsHint', 'активных проектов по группе')} />
                  )}
                </div>

                <section className="overflow-x-auto rounded-xl border bg-card p-4">
                  <Table data-testid="holding-summary-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('holding.table.company', 'Компания')}</TableHead>
                        {hrOk && (
                          <>
                            <TableHead className="text-right">
                              {t('holding.table.employees', 'Сотрудников (действ. / всего)')}
                            </TableHead>
                            <TableHead className="text-right">
                              {t('holding.table.staffingHeadcount', 'Численность по штату')}
                            </TableHead>
                            <TableHead className="text-right">{t('holding.table.staffingPayroll', 'ФОТ')}</TableHead>
                          </>
                        )}
                        {tasksOk && (
                          <>
                            <TableHead className="text-right">
                              {t('holding.table.projectsActive', 'Активные проекты')}
                            </TableHead>
                            <TableHead className="text-right">{t('holding.table.sitesActive', 'Объекты')}</TableHead>
                            <TableHead className="text-right">{t('holding.table.tasksOpen', 'Открытые задачи')}</TableHead>
                            <TableHead className="text-right">{t('holding.table.tasksOverdue', 'Просроченные')}</TableHead>
                            <TableHead className="text-right">
                              {t('holding.table.reportsLastDate', 'Последний отчёт')}
                            </TableHead>
                          </>
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row) => (
                        <TableRow key={row.slug}>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Building2 className="h-4 w-4 text-muted-foreground" />
                              <span className="font-medium">{row.name}</span>
                            </div>
                          </TableCell>
                          {hrOk && (
                            <>
                              <TableCell className="text-right tabular-nums">
                                {formatNumber(row.employeesActive)} / {formatNumber(row.employeesTotal)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">{formatNumber(row.staffingHeadcount)}</TableCell>
                              <TableCell className="text-right tabular-nums">{formatNumber(row.staffingPayrollFund)}</TableCell>
                            </>
                          )}
                          {tasksOk && (
                            <>
                              <TableCell className="text-right tabular-nums">{formatNumber(row.projectsActive)}</TableCell>
                              <TableCell className="text-right tabular-nums">{formatNumber(row.sitesActive)}</TableCell>
                              <TableCell className="text-right tabular-nums">{formatNumber(row.tasksOpen)}</TableCell>
                              <TableCell className="text-right tabular-nums">
                                {row.tasksOverdue !== null && row.tasksOverdue > 0 ? (
                                  <Badge variant="destructive">{formatNumber(row.tasksOverdue)}</Badge>
                                ) : (
                                  formatNumber(row.tasksOverdue)
                                )}
                              </TableCell>
                              <TableCell className="text-right">{formatDate(row.reportsLastDate)}</TableCell>
                            </>
                          )}
                        </TableRow>
                      ))}
                      {rows.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={columnCount} className="py-8 text-center text-sm text-muted-foreground">
                            {t('holding.table.empty', 'В группе нет ни одной действующей компании со строками сводки.')}
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                    {rows.length > 0 && (
                      <TableFooter>
                        <TableRow>
                          <TableCell className="font-semibold">{t('holding.table.totalsRow', 'Итого по группе')}</TableCell>
                          {hrOk && (
                            <>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(headcountTotals?.employees_active ?? null)} / {formatNumber(headcountTotals?.employees_total ?? null)}
                              </TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(headcountTotals?.staffing_headcount ?? null)}
                              </TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(headcountTotals?.staffing_payroll_fund ?? null)}
                              </TableCell>
                            </>
                          )}
                          {tasksOk && (
                            <>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(projectsTotals?.projects_active ?? null)}
                              </TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(projectsTotals?.sites_active ?? null)}
                              </TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(projectsTotals?.tasks_open ?? null)}
                              </TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">
                                {formatNumber(projectsTotals?.tasks_overdue ?? null)}
                              </TableCell>
                              {/* Дату последнего отчёта в totals не складываем — бэкенд её тоже не отдаёт. */}
                              <TableCell className="text-right">{DASH}</TableCell>
                            </>
                          )}
                        </TableRow>
                      </TableFooter>
                    )}
                  </Table>
                </section>
              </>
            )}
          </>
        )}

        {/* Бюджет, закупки и оплаты — свой замок (узел bpp.holding: ФД, ГД)
            и своё состояние: нет права — раздела нет, остальная сводка не
            страдает, и наоборот — сбой численности или работ его не прячет. */}
        <BppGroupSection />
      </main>
      <Footer />
    </div>
  );
};

export default GroupSummary;
