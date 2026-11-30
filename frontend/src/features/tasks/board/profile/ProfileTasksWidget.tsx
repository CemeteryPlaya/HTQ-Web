/**
 * Блок «Мои задачи» в профиле (K-27, этап S6): новые задачи — назначенные мне
 * другими и ещё не открытые (K-28), ближайшие по сроку из «К выполнению»,
 * «В работе» и «На проверке», счётчики открытых колонок личной доски и
 * просроченные. Клик открывает карточку окном поверх личной доски.
 *
 * Без `tasks:read` и при выключенном у компании модуле задач блока нет:
 * запрос не уходит до ответа реестра сервисов, иначе ответ 503 открыл бы
 * окно «сервис выключен» прямо в профиле. Сбой сводки блок тоже прячет —
 * профиль из-за него не ломается.
 */
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ArrowRight, Plus, SquareKanban } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/usePermissions';
import { useServiceStatus } from '@/hooks/useServiceStatus';
import { TASK_STATUS } from '@/lib/tasks/status';
import type { TaskStatus } from '@/types/tasks';

import { cardUrl } from '../boardRoutes';
import { CardBadges } from '../CardBadges';
import { usePersonalSummary } from '../hooks/useBoard';
import type { BoardCard } from '../types';

const K = 'tasks.profile';
/** Счётчики — только открытых колонок: «Готово» и «Отменено» не дело на сегодня. */
const OPEN_STATUSES: readonly TaskStatus[] = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked'];
const BLOCK = 'bg-card rounded-3xl border p-6 shadow-2xs hover:shadow-xs transition-all';

function CardRow({ card, fresh = false }: { card: BoardCard; fresh?: boolean }) {
  const { t } = useTranslation();
  return (
    <li>
      <Link to={cardUrl(card.id)}
        className="flex items-start gap-3 rounded-xl border bg-muted/30 px-4 py-3 transition-colors hover:bg-muted/50">
        {fresh && (
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
        )}
        <span className="min-w-0 flex-1">
          {card.labels.length > 0 && (
            <span className="mb-1 flex flex-wrap gap-1" aria-hidden>
              {card.labels.map((label) => (
                <span key={label.id} title={label.name} className="h-1.5 w-8 rounded-full"
                  style={{ backgroundColor: label.color }} />
              ))}
            </span>
          )}
          <span className="block truncate text-sm font-semibold">
            {fresh && <><span className="sr-only">{t(`${K}.newMark`)}</span>{' '}</>}
            {card.summary}
          </span>
          <span className="block text-xs text-muted-foreground">
            {card.key} · {t(TASK_STATUS[card.status].labelKey, card.status)}
          </span>
          <CardBadges card={card} />
        </span>
      </Link>
    </li>
  );
}

function CardList({ title, count, cards, fresh = false }: {
  title: string;
  count?: number;
  cards: BoardCard[];
  fresh?: boolean;
}) {
  return (
    <section className="space-y-2">
      <h4 className="px-1 text-sm font-semibold text-muted-foreground">
        {title}{count !== undefined && <> <span className="tabular-nums">{count}</span></>}
      </h4>
      <ul className="space-y-2">
        {cards.map((card) => <CardRow key={card.id} card={card} fresh={fresh} />)}
      </ul>
    </section>
  );
}

export function ProfileTasksWidget() {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const services = useServiceStatus();
  const allowed = !permissions.isLoading && permissions.atLeast('tasks', 'read')
    && services.loaded && !services.isDisabled('tasks');
  const { data, isPending, isError } = usePersonalSummary(allowed);
  if (!allowed || isError) return null;

  const counts = new Map(data?.columns.map((column) => [column.status, column.count]) ?? []);
  const total = data ? data.columns.reduce((sum, column) => sum + column.count, 0) : 0;
  const open = OPEN_STATUSES.filter((status) => (counts.get(status) ?? 0) > 0);

  return (
    <section aria-labelledby="profile-tasks-title" className={BLOCK}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2">
          <SquareKanban className="h-5 w-5 text-primary" />
          <h3 id="profile-tasks-title" className="text-lg font-bold">{t(`${K}.title`)}</h3>
        </div>
        <Button asChild size="sm" variant="outline" className="gap-1.5 rounded-xl">
          <Link to="/tasks/board">
            {t(`${K}.openBoard`)}
            <ArrowRight className="h-4 w-4" />
          </Link>
        </Button>
      </div>

      {isPending || !data ? (
        <div className="space-y-2">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : total === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-6 text-center">
          <p className="text-sm text-muted-foreground">{t(`${K}.empty`)}</p>
          <Button asChild size="sm" className="mt-3 gap-1.5 rounded-xl">
            <Link to="/tasks/board"><Plus className="h-4 w-4" />{t(`${K}.create`)}</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {(open.length > 0 || data.overdue_count > 0) && (
            <ul aria-label={t(`${K}.counters`)} className="flex flex-wrap gap-2 px-1">
              {open.map((status) => (
                <li key={status} className="rounded-lg bg-muted px-2.5 py-1 text-xs">
                  {t(TASK_STATUS[status].labelKey, status)}{' '}
                  <span className="font-semibold tabular-nums">{counts.get(status)}</span>
                </li>
              ))}
              {data.overdue_count > 0 && (
                <li className="rounded-lg bg-destructive/10 px-2.5 py-1 text-xs text-destructive">
                  {t(`${K}.overdue`)}{' '}
                  <span className="font-semibold tabular-nums">{data.overdue_count}</span>
                </li>
              )}
            </ul>
          )}
          {data.new.length > 0 && (
            <CardList title={t(`${K}.new`)} count={data.new_count} cards={data.new} fresh />
          )}
          {data.upcoming.length > 0 ? (
            <CardList title={t(`${K}.upcoming`)} cards={data.upcoming} />
          ) : (
            <p className="px-1 text-sm text-muted-foreground">{t(`${K}.noUpcoming`)}</p>
          )}
        </div>
      )}
    </section>
  );
}
