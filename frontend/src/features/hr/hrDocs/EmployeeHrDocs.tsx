/**
 * Раздел «Кадровые документы» вкладки «Личное дело» (`?section=hr-docs`):
 * приказы, премии, поощрения, взыскания, отпуска и командировки одного
 * сотрудника — ссылками на их карточки (`/hr/<тип>/<id>`). Типы — только те,
 * на узел которых у вызывающего есть `view` (сервер присылает лишь их).
 * «Создать» ведёт на экран документов с уже выбранным сотрудником.
 */
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';

import { employeeHrDocsKey, fetchEmployeeHrDocs } from '@/api/hrDocs';
import { ApprovalStateBadge } from '@/components/signoff/states';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/usePermissions';

import { DOC_CONFIGS, money } from './docConfig';

export function EmployeeHrDocs({ employeeId }: { employeeId: number }) {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const query = useQuery({
    queryKey: employeeHrDocsKey(employeeId),
    queryFn: () => fetchEmployeeHrDocs(employeeId),
  });

  if (query.isLoading) return <Skeleton className="h-40 rounded-2xl" />;
  if (query.isError || !query.data) {
    return (
      <p className="rounded-2xl border bg-card p-6 text-center text-sm text-destructive">
        {t('hr.docs.loadError', 'Не удалось загрузить документы')}
      </p>
    );
  }
  const documents = query.data.documents;
  const groups = DOC_CONFIGS.filter((config) => config.perEmployee && documents[config.key] !== undefined);

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {groups.map((config) => {
        const rows = documents[config.key] ?? [];
        return (
          <section key={config.key} className="rounded-2xl border bg-card" aria-labelledby={`emp-docs-${config.key}`}>
            <header className="flex items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2">
              <h4 id={`emp-docs-${config.key}`} className="text-sm font-semibold">
                {t(config.tabKey, config.tabFallback)}
                <span className="ml-1.5 text-xs font-normal tabular-nums text-muted-foreground">{rows.length}</span>
              </h4>
              {permissions.can(config.node, 'create') && (
                <Button asChild size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs">
                  <Link to={`/hr/${config.key}?new=1&employee_id=${employeeId}`}>
                    <Plus className="h-3.5 w-3.5" />{t('hr.docs.create', 'Создать')}
                  </Link>
                </Button>
              )}
            </header>
            {rows.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{t('hr.docs.noneForEmployee', 'Нет')}</p>
            ) : (
              <ul className="divide-y">
                {rows.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                    <Link to={row.url} className="min-w-0 hover:underline focus-visible:underline">
                      <span className="block truncate">
                        {[config.summary(row), config.money ? money(row[config.money.field]) : '']
                          .filter(Boolean).join(' · ')}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {[row.registration?.label, !row.registration && fromIsoDate(row.date)]
                          .filter(Boolean).join(' · ')}
                      </span>
                    </Link>
                    {row.approval_state && <ApprovalStateBadge state={row.approval_state} />}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

export default EmployeeHrDocs;
