/**
 * «Объекты» на карточке «Проекта» (26.11): где идут работы проекта и
 * сколько людей числится на каждом объекте. Объект связан с «Проектом» в
 * модуле «Объекты» (форма объекта) или в «Задачах» — через доску проекта;
 * численность — только числа, ФИО остаются в кадрах.
 *
 * Карточка объекта (`/objects/:id`) — ссылкой у держателя узла `hr.sites`;
 * остальным — просто строка. Нет объектов — раздел говорит, где их связать.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MapPin, Users } from 'lucide-react';

import { fetchProjectSites, projectSitesKey } from '@/api/sites';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/usePermissions';

const K = 'bpp.projects.sites';

export function ProjectSitesSection({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const canOpen = permissions.can('hr.sites', 'view');
  const query = useQuery({
    queryKey: projectSitesKey(projectId), queryFn: () => fetchProjectSites(projectId),
  });
  const title = t(`${K}.title`, 'Объекты');
  if (query.data && !query.data.available) return null;

  return (
    <section className="space-y-3" aria-label={title}>
      <h3 className="text-lg font-semibold">{title}</h3>
      {query.isLoading ? (
        <Skeleton className="h-10 w-full" />
      ) : query.isError ? (
        <p className="text-sm text-destructive">{t(`${K}.loadError`, 'Не удалось загрузить объекты')}</p>
      ) : !query.data?.items.length ? (
        <p className="text-sm text-muted-foreground">
          {t(`${K}.empty`, 'Объекты не связаны с проектом. Связать — в форме объекта (раздел «Объекты»).')}
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {query.data.items.map((site) => (
            <li key={site.id} className="flex items-start justify-between gap-3 rounded-xl border px-3 py-2">
              <span className="min-w-0">
                {canOpen ? (
                  <Link to={`/objects/${site.id}`} className="font-medium text-primary hover:underline">
                    {site.name}
                  </Link>
                ) : (
                  <span className="font-medium">{site.name}</span>
                )}
                {site.region && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <MapPin className="h-3 w-3" aria-hidden />{site.region}
                  </span>
                )}
              </span>
              {site.headcount !== null && (
                <span className="flex shrink-0 items-center gap-1 text-sm tabular-nums"
                  title={t(`${K}.headcountHint`, 'Сотрудников на объекте')}>
                  <Users className="h-4 w-4 text-muted-foreground" aria-hidden />
                  {site.headcount}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default ProjectSitesSection;
