/**
 * Модуль «Объекты» (25.11) — `/objects`: где работают люди вне центрального
 * офиса. Вверху — сколько людей в ЦО и сколько на объектах (в области
 * кадровика), ниже — объекты с численностью: действующие, приостановленные и
 * закрытые. Объект открывается своей карточкой (`/objects/:id`) со списком
 * людей; «Сотрудники ЦО» и «на объектах» ведут в реестр «Сотрудники» с нужной
 * вкладкой. Заводит объект держатель `hr.sites: create` — сервер отдаёт
 * `can_create`.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Building2, FolderKanban, HardHat, MapPin, Plane, Plus, Search, Users } from 'lucide-react';

import { SITES_KEY, fetchSites, type SiteCard } from '@/api/sites';
import { BackToProfile } from '@/components/BackToProfile';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import { SiteFormDialog } from './SiteFormDialog';
import { SiteStatusBadge } from './SiteStatusBadge';

const K = 'sites';

type Filter = 'open' | 'all';

export default function SitesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: SITES_KEY, queryFn: fetchSites });
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);

  const items = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.items ?? [])
      .filter((site) => filter === 'all' || site.status !== 'closed')
      .filter((site) => !needle || [site.name, site.code, site.region, site.address,
        ...(site.projects ?? []).map((p) => p.label)]
        .some((value) => value?.toLowerCase().includes(needle)));
  }, [data, filter, search]);
  const closedCount = (data?.items ?? []).filter((site) => site.status === 'closed').length;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className="flex-1">
        <div className="container mx-auto space-y-6 px-4 py-8">
          <div className="flex flex-col gap-4">
            <BackToProfile className="mb-0" />
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-sm uppercase tracking-[0.3em] text-muted-foreground">
                  <HardHat className="h-4 w-4" aria-hidden />
                  {t(`${K}.eyebrow`, 'Кадры')}
                </div>
                <h1 className="font-display text-3xl font-semibold text-foreground">
                  {t(`${K}.title`, 'Объекты')}
                </h1>
                <p className="max-w-3xl text-muted-foreground">
                  {t(`${K}.subtitle`, 'Где работают люди вне центрального офиса: площадки проектов, вахты, объекты за границей. Сотрудник без объекта числится в ЦО.')}
                </p>
              </div>
              {data?.can_create && data.available && (
                <Button className="gap-1.5" onClick={() => setCreating(true)}>
                  <Plus className="h-4 w-4" />{t(`${K}.new`, 'Новый объект')}
                </Button>
              )}
            </div>
          </div>

          {isLoading && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Skeleton className="h-24" /><Skeleton className="h-24" /><Skeleton className="h-24" />
            </div>
          )}
          {error && (
            <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
              {t(`${K}.loadFailed`, 'Не удалось загрузить объекты — нет доступа или сервис недоступен.')}
            </p>
          )}

          {data && (
            <>
              <ul className={cn('grid gap-3 sm:grid-cols-3', data.totals.on_trips != null && 'lg:grid-cols-4')}
                aria-label={t(`${K}.totalsLabel`, 'Численность')}>
                <li>
                  <Link to="/hr/employees?placement=office"
                    className="block h-full rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Building2 className="h-4 w-4" aria-hidden />{t(`${K}.office`, 'Центральный офис')}
                    </div>
                    <div className="mt-2 text-3xl font-semibold tabular-nums">{data.totals.office}</div>
                  </Link>
                </li>
                <li>
                  <Link to="/hr/employees?placement=site"
                    className="block h-full rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <HardHat className="h-4 w-4" aria-hidden />{t(`${K}.onSites`, 'На объектах')}
                    </div>
                    <div className="mt-2 text-3xl font-semibold tabular-nums">{data.totals.sites}</div>
                  </Link>
                </li>
                <li className="rounded-2xl border bg-card p-4">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Users className="h-4 w-4" aria-hidden />{t(`${K}.total`, 'Всего работают')}
                  </div>
                  <div className="mt-2 text-3xl font-semibold tabular-nums">{data.totals.total}</div>
                </li>
                {/* Связь ЦО и объектов (25.11): сколько людей сейчас на объектах
                    в командировке — их место работы не меняется. */}
                {data.totals.on_trips != null && (
                  <li>
                    <Link to="/hr/business-trips"
                      className="block h-full rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40">
                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Plane className="h-4 w-4" aria-hidden />{t(`${K}.onTrips`, 'В командировках на объектах')}
                      </div>
                      <div className="mt-2 text-3xl font-semibold tabular-nums">{data.totals.on_trips}</div>
                    </Link>
                  </li>
                )}
              </ul>

              {!data.available ? (
                <p className="rounded-xl border bg-card p-6 text-center text-muted-foreground">
                  {t(`${K}.unavailable`, 'Справочник объектов ведётся в модуле «Задачи», а он у компании выключен.')}
                </p>
              ) : (
                <section className="space-y-3" aria-label={t(`${K}.listLabel`, 'Список объектов')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative min-w-[220px] max-w-sm flex-1">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
                        className="h-9 pl-8" autoComplete="off"
                        aria-label={t(`${K}.search`, 'Поиск по названию, коду, региону')}
                        placeholder={t(`${K}.search`, 'Поиск по названию, коду, региону')} />
                    </div>
                    <ToggleGroup type="single" value={filter}
                      onValueChange={(value) => { if (value) setFilter(value as Filter); }}
                      aria-label={t(`${K}.filterLabel`, 'Какие объекты')}>
                      <ToggleGroupItem value="open" size="sm">{t(`${K}.filterOpen`, 'Действующие')}</ToggleGroupItem>
                      <ToggleGroupItem value="all" size="sm" className="gap-1.5">
                        {t(`${K}.filterAll`, 'Все, с закрытыми')}
                        <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{closedCount}</span>
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>

                  {items.length === 0 ? (
                    <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                      {data.items.length === 0
                        ? t(`${K}.empty`, 'Объектов пока нет. Заведите первый — и укажите его сотрудникам в карточке.')
                        : t(`${K}.nothingFound`, 'По условиям ничего не нашлось.')}
                    </p>
                  ) : (
                    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {items.map((site: SiteCard) => (
                        <li key={site.id}>
                          <button type="button" onClick={() => navigate(`/objects/${site.id}`)}
                            className={cn('flex h-full w-full flex-col gap-2 rounded-2xl border bg-card p-4 text-left transition-colors hover:bg-muted/40',
                              site.status === 'closed' && 'opacity-70')}>
                            <div className="flex w-full items-start justify-between gap-2">
                              <span className="min-w-0">
                                <span className="block truncate font-semibold">{site.name}</span>
                                {site.code && <span className="text-xs text-muted-foreground">{site.code}</span>}
                              </span>
                              <SiteStatusBadge status={site.status} />
                            </div>
                            {(site.region || site.address) && (
                              <span className="flex items-start gap-1.5 text-sm text-muted-foreground">
                                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                                {[site.region, site.address].filter(Boolean).join(' · ')}
                              </span>
                            )}
                            {/* «Проекты» объекта (26.11): коды, полное название — подсказкой. */}
                            {site.projects && site.projects.length > 0 && (
                              <span className="flex flex-wrap items-center gap-1 text-xs">
                                <FolderKanban className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                                {site.projects.map((project) => (
                                  <span key={project.board_id} title={project.label}
                                    className="rounded-md bg-primary/10 px-1.5 py-0.5 text-primary">
                                    {project.code ?? project.name}
                                  </span>
                                ))}
                              </span>
                            )}
                            <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                              <span className="flex items-center gap-1.5">
                                <Users className="h-4 w-4 text-muted-foreground" aria-hidden />
                                {t(`${K}.headcount`, 'Сотрудников: {{count}}', { count: site.headcount })}
                              </span>
                              {Boolean(site.on_trip) && (
                                <span className="flex items-center gap-1.5 text-sky-700 dark:text-sky-300">
                                  <Plane className="h-4 w-4" aria-hidden />
                                  {t(`${K}.onTrip`, 'в командировке: {{count}}', { count: site.on_trip })}
                                </span>
                              )}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </main>
      <Footer />

      <SiteFormDialog open={creating} site={null} onClose={() => setCreating(false)}
        onSaved={(saved) => {
          setCreating(false);
          qc.invalidateQueries({ queryKey: SITES_KEY });
          qc.invalidateQueries({ queryKey: ['hr-work-sites'] });
          navigate(`/objects/${saved.id}`);
        }} />
    </div>
  );
}
