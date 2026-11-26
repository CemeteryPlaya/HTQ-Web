/**
 * Карточка объекта (модуль «Объекты», 25.11) — `/objects/:id`: реквизиты
 * объекта, его люди (в области кадровика) и правка для держателя
 * `hr.sites: edit`. Человека на объект ставят в его карточке сотрудника
 * (поле «Объект») — здесь только состав; ссылка «Открыть в реестре» ведёт в
 * «Сотрудники» с этим объектом.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, FolderKanban, MapPin, Pencil, Plane, Users } from 'lucide-react';

import { SITES_KEY, fetchSite, siteKey, type SiteEmployee, type SiteTrip } from '@/api/sites';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usePermissions } from '@/hooks/usePermissions';
import { cn } from '@/lib/utils';

import { SiteFormDialog } from './SiteFormDialog';
import { SiteStatusBadge } from './SiteStatusBadge';

const K = 'sites';

const fio = (e: SiteEmployee) => [e.last_name, e.first_name, e.middle_name].filter(Boolean).join(' ');

type Direction = 'in' | 'out';

const TRIP_STATE: Record<Direction, Record<SiteTrip['state'], { fallback: string; tone: string }>> = {
  in: {
    now: { fallback: 'На объекте сейчас', tone: 'bg-sky-500/10 text-sky-700 dark:text-sky-300' },
    planned: { fallback: 'Приедет', tone: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
    pending: { fallback: 'На согласовании', tone: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  },
  out: {
    now: { fallback: 'Сейчас там', tone: 'bg-sky-500/10 text-sky-700 dark:text-sky-300' },
    planned: { fallback: 'Уедет', tone: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
    pending: { fallback: 'На согласовании', tone: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  },
};

const SECTION: Record<Direction, { key: string; fallback: string; empty: string; emptyFallback: string }> = {
  in: { key: 'trips', fallback: 'Приехали в командировку', empty: 'noTrips',
    emptyFallback: 'Сейчас и в ближайшие дни никто не приезжает в командировку.' },
  out: { key: 'outgoing', fallback: 'Уехали в командировку', empty: 'noOutgoing',
    emptyFallback: 'Люди объекта в командировки не уезжают.' },
};

/** Командировки с проекта на проект (25.11): кто приехал на объект (откуда) и
 *  кто из людей объекта уехал (куда) — по датам; клик — документ командировки. */
function TripsSection({ trips, direction }: { trips: SiteTrip[]; direction: Direction }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const section = SECTION[direction];
  const title = t(`${K}.${section.key}`, section.fallback);
  // Проекты объектов (26.11): «с объекта «Экибастуз» (П-012)».
  const codes = (list?: string[]) => (list && list.length ? ` (${list.join(', ')})` : '');
  const place = (trip: SiteTrip) => {
    if (direction === 'out') return `${trip.destination}${codes(trip.to_projects)}`;
    return trip.home_site_name
      ? t(`${K}.fromSite`, 'с объекта «{{site}}»', { site: trip.home_site_name }) + codes(trip.home_projects)
      : t(`${K}.fromOffice`, 'ЦО · {{department}}', { department: trip.department_name ?? '—' });
  };
  return (
    <section className="space-y-3" aria-label={title}>
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Plane className={cn('h-5 w-5 text-primary', direction === 'out' && 'rotate-45')} aria-hidden />
        {title}
        <span className="rounded-full bg-muted px-2 text-sm tabular-nums">{trips.length}</span>
      </h2>
      {trips.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t(`${K}.${section.empty}`, section.emptyFallback)}
        </p>
      ) : (
        <div className="overflow-hidden rounded-2xl border bg-card">
          <Table className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>{t(`${K}.table.employee`, 'Сотрудник')}</TableHead>
                <TableHead>{direction === 'in' ? t(`${K}.table.from`, 'Откуда') : t(`${K}.table.to`, 'Куда')}</TableHead>
                <TableHead>{t(`${K}.table.period`, 'Период')}</TableHead>
                <TableHead>{t(`${K}.table.state`, 'Состояние')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {trips.map((trip) => (
                <TableRow key={trip.id} className="cursor-pointer hover:bg-muted/40"
                  onClick={() => navigate(trip.url)}>
                  <TableCell>
                    <div className="font-medium">{trip.full_name}</div>
                    <div className="text-xs text-muted-foreground">
                      {[trip.position_title, trip.purpose].filter(Boolean).join(' · ')}
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{place(trip)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {fromIsoDate(trip.date_from)}–{fromIsoDate(trip.date_to)}
                    <span className="text-muted-foreground"> ({trip.days} {t('hr.docs.daysShort', 'дн.')})</span>
                  </TableCell>
                  <TableCell>
                    <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium',
                      TRIP_STATE[direction][trip.state].tone)}>
                      {t(`${K}.tripState.${direction}.${trip.state}`, TRIP_STATE[direction][trip.state].fallback)}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

export default function SiteDetailPage() {
  const { t } = useTranslation();
  const permissions = usePermissions();
  // Карточка «Проекта» живёт в разделе «Закупки и оплаты» (гейт bpp:read).
  const canOpenProjects = permissions.atLeast('bpp', 'read');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id } = useParams();
  const siteId = Number(id);
  const valid = Number.isFinite(siteId) && siteId > 0;
  const { data, isLoading, error } = useQuery({
    queryKey: siteKey(siteId), queryFn: () => fetchSite(siteId), enabled: valid,
  });
  const [editing, setEditing] = useState(false);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className="flex-1">
        <div className="container mx-auto space-y-6 px-4 py-8">
          <Link to="/objects" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" />{t(`${K}.back`, 'Все объекты')}
          </Link>

          {isLoading && <Skeleton className="h-40" />}
          {(error || !valid) && (
            <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
              {t(`${K}.notFound`, 'Объект не найден или нет доступа.')}
            </p>
          )}

          {data && (
            <>
              <section className="space-y-3 rounded-3xl border bg-card p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="font-display text-3xl font-semibold">{data.name}</h1>
                      <SiteStatusBadge status={data.status} />
                    </div>
                    {data.code && <div className="text-sm text-muted-foreground">{data.code}</div>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {/* Связь ЦО и объекта (25.11): командировка на этот объект —
                        новый документ с уже выбранным объектом. */}
                    {data.can_send_trip && data.status !== 'closed' && (
                      <Button asChild className="gap-1.5">
                        <Link to={`/hr/business-trips?new=1&site_id=${data.id}`}>
                          <Plane className="h-4 w-4" />{t(`${K}.sendTripHere`, 'Командировать сюда')}
                        </Link>
                      </Button>
                    )}
                    {data.can_edit && (
                      <Button variant="outline" className="gap-1.5" onClick={() => setEditing(true)}>
                        <Pencil className="h-4 w-4" />{t(`${K}.edit`, 'Изменить')}
                      </Button>
                    )}
                  </div>
                </div>
                {(data.region || data.address) && (
                  <p className="flex items-start gap-1.5 text-muted-foreground">
                    <MapPin className="mt-1 h-4 w-4 shrink-0" aria-hidden />
                    {[data.region, data.address].filter(Boolean).join(' · ')}
                  </p>
                )}
                {/* «Проекты» объекта (26.11): ссылкой на карточку «Проекта», если
                    раздел «Закупки и оплаты» открыт вызывающему. */}
                {data.projects && data.projects.length > 0 && (
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <FolderKanban className="h-4 w-4" aria-hidden />
                      {t(`${K}.projects`, 'Проекты:')}
                    </span>
                    {data.projects.map((project) => (project.ref && canOpenProjects ? (
                      <Link key={project.board_id} to={`/bpp/projects/${project.ref}`}
                        className="text-primary hover:underline">{project.label}</Link>
                    ) : (
                      <span key={project.board_id}>{project.label}</span>
                    )))}
                  </p>
                )}
                {data.description && <p className="whitespace-pre-line">{data.description}</p>}
              </section>

              <section className="space-y-3" aria-label={t(`${K}.staff`, 'Сотрудники объекта')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-lg font-semibold">
                    <Users className="h-5 w-5 text-primary" aria-hidden />
                    {t(`${K}.staff`, 'Сотрудники объекта')}
                    <span className="rounded-full bg-muted px-2 text-sm tabular-nums">{data.headcount}</span>
                  </h2>
                  <Link to={`/hr/employees?placement=site&site=${data.id}`} className="text-sm text-primary hover:underline">
                    {t(`${K}.openRegistry`, 'Открыть в реестре «Сотрудники»')}
                  </Link>
                </div>
                {data.employees.length === 0 ? (
                  <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                    {t(`${K}.noStaff`, 'На объекте пока никого. Объект ставится сотруднику в его карточке — поле «Объект».')}
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-2xl border bg-card">
                    <Table className="text-sm">
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t(`${K}.table.employee`, 'Сотрудник')}</TableHead>
                          <TableHead>{t(`${K}.table.position`, 'Должность')}</TableHead>
                          <TableHead className="hidden md:table-cell">{t(`${K}.table.department`, 'Отдел')}</TableHead>
                          <TableHead>{t(`${K}.table.now`, 'Сейчас')}</TableHead>
                          {data.can_send_trip && <TableHead className="w-[1%]" />}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.employees.map((emp) => (
                          <TableRow key={emp.id} className="cursor-pointer hover:bg-muted/40"
                            onClick={() => navigate(`/hr/employees/${emp.id}`)}>
                            <TableCell className="font-medium">{fio(emp)}</TableCell>
                            <TableCell>{emp.position?.title ?? '—'}</TableCell>
                            <TableCell className="hidden md:table-cell text-muted-foreground">
                              {emp.department?.name ?? '—'}
                            </TableCell>
                            <TableCell>
                              {emp.absence ? (
                                <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium',
                                  emp.absence.kind === 'trip'
                                    ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                                    : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>
                                  {emp.absence.label}
                                </span>
                              ) : (
                                <span className="text-xs text-muted-foreground">{t(`${K}.atWork`, 'на объекте')}</span>
                              )}
                            </TableCell>
                            {/* С проекта на проект (25.11): новая командировка с
                                этим человеком — объект назначения выбирают в форме. */}
                            {data.can_send_trip && (
                              <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                                <Button asChild size="sm" variant="ghost" className="h-8 gap-1.5">
                                  <Link to={`/hr/business-trips?new=1&employee_id=${emp.id}`}>
                                    <Plane className="h-3.5 w-3.5" />{t(`${K}.sendTrip`, 'Командировать')}
                                  </Link>
                                </Button>
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              {data.trips && <TripsSection trips={data.trips} direction="in" />}
              {data.outgoing && <TripsSection trips={data.outgoing} direction="out" />}
            </>
          )}
        </div>
      </main>
      <Footer />

      {data && (
        <SiteFormDialog open={editing} site={data} onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            qc.invalidateQueries({ queryKey: SITES_KEY });
            qc.invalidateQueries({ queryKey: ['hr-work-sites'] });
          }} />
      )}
    </div>
  );
}
