/**
 * «Обзор» раздела «Тендеры» (ревью 22.11, H-22; образец — «Обзор» БЗО):
 * стартовая страница по ролям, что показать и какие числа — решает сервер
 * (`GET /api/tender/v1/overview`).
 *
 * - Сверху — «что ждёт меня»: решения по выбору победителя (очередь
 *   согласований), заявки на доработке и черновики, утверждённые заявки без
 *   тендера, тендеры к вскрытию, к выбору победителя и к приёмке.
 * - Ниже — статусы заявок и тендеров чипами; каждый чип и каждая карточка —
 *   ссылка на реестр с тем же отбором, число совпадает с его `total`.
 * - Блока нет у того, кому не открыт его узел: карточек «0» без права не
 *   рисуется. «Создать заявку» — по `can_create` сервера.
 * - Свежие числа при каждом открытии (`staleTime: 0`).
 */
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  ClipboardList, FileQuestion, Gavel, PackageCheck, Plus, Scale, Stamp, Timer,
  type LucideIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

import { TENDER_REQUEST_STATUSES, TENDER_STATUSES, type StatusDef } from '../core/statuses';
import {
  overviewApi, overviewKeys, requestsHref, tendersHref, type TenderOverview,
} from './api';

interface Stat {
  key: string;
  icon: LucideIcon;
  label: string;
  value: number;
  hint?: string;
  to: string;
  /** Подсветить: что-то ждёт действия. */
  urgent?: boolean;
}

function StatCard({ stat }: { stat: Stat }) {
  const Icon = stat.icon;
  return (
    <Link to={stat.to} data-stat={stat.key}
      className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card className={cn('h-full transition-colors hover:border-primary',
        stat.urgent && stat.value > 0 && 'border-amber-300 dark:border-amber-800')}>
        <CardHeader className="pb-3">
          <CardDescription className="flex items-center gap-2">
            <Icon className="h-4 w-4" />
            {stat.label}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-3xl font-bold tabular-nums">{stat.value}</p>
          {stat.hint && <p className="mt-1 text-xs text-muted-foreground">{stat.hint}</p>}
        </CardContent>
      </Card>
    </Link>
  );
}

function StatusChips({
  counts, dictionary, href,
}: {
  counts: Record<string, number>;
  dictionary: Record<string, StatusDef>;
  href: (status: string) => string;
}) {
  const { t } = useTranslation();
  const shown = Object.keys(dictionary).filter((code) => (counts[code] ?? 0) > 0);
  if (!shown.length) {
    return <p className="text-sm text-muted-foreground">{t('tender.overview.nothing', 'Документов пока нет')}</p>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {shown.map((code) => (
        <Link key={code} to={href(code)} data-chip={code}
          className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs hover:border-primary hover:text-primary">
          {t(dictionary[code].labelKey, dictionary[code].label)}
          <span className="font-semibold tabular-nums">{counts[code]}</span>
        </Link>
      ))}
    </div>
  );
}

function Section({ title, icon: Icon, action, children }: {
  title: string; icon: LucideIcon; action?: ReactNode; children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="h-4 w-4" />
          {title}
        </CardTitle>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function myWork(data: TenderOverview, t: TFunction): Stat[] {
  const stats: Stat[] = [];
  const req = data.requests?.by_status ?? {};
  const tnd = data.tenders;
  if (data.approvals) {
    stats.push({
      key: 'approvals', icon: Stamp, value: data.approvals.pending, to: '/signoff', urgent: true,
      label: t('tender.overview.approvals', 'Ждут моего решения'),
      hint: t('tender.overview.approvalsHint', 'проверка качества и утверждение выбора победителя'),
    });
  }
  if (data.requests) {
    if (data.requests.can_create) {
      stats.push({
        key: 'rework', icon: FileQuestion, value: req.rework ?? 0, to: requestsHref('rework'), urgent: true,
        label: t('tender.overview.rework', 'Заявки на доработке'),
      });
      stats.push({
        key: 'drafts', icon: ClipboardList, value: req.draft ?? 0, to: requestsHref('draft'),
        label: t('tender.overview.drafts', 'Черновики заявок'),
      });
    }
    if (tnd?.can_create) {
      stats.push({
        key: 'approved', icon: Gavel, value: req.approved ?? 0, to: requestsHref('approved'), urgent: true,
        label: t('tender.overview.approved', 'Утверждены — объявить тендер'),
      });
    }
  }
  if (tnd) {
    stats.push({
      key: 'intake', icon: Timer, value: tnd.by_status.intake ?? 0, to: tendersHref({ status: 'intake' }),
      label: t('tender.overview.intake', 'Идёт приём предложений'),
    });
    stats.push({
      key: 'to_open', icon: Gavel, value: tnd.queues.to_open ?? 0, to: tendersHref({ queue: 'to_open' }),
      urgent: true, label: t('tender.overview.toOpen', 'К вскрытию'),
      hint: t('tender.overview.toOpenHint', 'срок приёма прошёл или ответили все участники'),
    });
    stats.push({
      key: 'award', icon: Scale, value: tnd.queues.award ?? 0, to: tendersHref({ queue: 'award' }),
      urgent: true, label: t('tender.overview.award', 'Выбор победителя'),
      hint: t('tender.overview.awardHint', 'вскрыты или возвращены на доработку'),
    });
    stats.push({
      key: 'on_approval', icon: Stamp, value: tnd.by_status.on_approval ?? 0,
      to: tendersHref({ status: 'on_approval' }),
      label: t('tender.overview.onApproval', 'Выбор на утверждении'),
    });
    stats.push({
      key: 'delivery', icon: PackageCheck, value: tnd.queues.delivery ?? 0,
      to: tendersHref({ queue: 'delivery' }), urgent: true,
      label: t('tender.overview.delivery', 'Ждут приёмки поставки'),
      hint: t('tender.overview.deliveryHint', 'документы в БЗО или идёт поставка'),
    });
  }
  return stats;
}

export default function TenderOverviewPage() {
  const { t } = useTranslation();
  const { data, isLoading, isError } = useQuery({
    queryKey: overviewKeys.all,
    queryFn: overviewApi.get,
    staleTime: 0,
    refetchOnMount: 'always',
  });

  if (isLoading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-28 w-full" />)}
      </div>
    );
  }
  if (isError || !data) {
    return (
      <p className="text-sm text-destructive">
        {t('tender.overview.loadFailed', 'Не удалось загрузить обзор. Обновите страницу.')}
      </p>
    );
  }

  const stats = myWork(data, t);
  const empty = !data.requests && !data.tenders;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{t('tender.overview.title', 'Обзор')}</h2>
        {data.requests?.can_create && (
          <Button asChild>
            <Link to="/tender/requests/new">
              <Plus className="mr-1.5 h-4 w-4" />
              {t('tender.requests.create', 'Создать заявку')}
            </Link>
          </Button>
        )}
      </div>

      {empty ? (
        <div className="rounded-2xl border bg-card p-10 text-center text-sm text-muted-foreground">
          {t('tender.overview.noAccess', 'В разделе нет документов, доступных вашей роли.')}
        </div>
      ) : (
        <>
          {stats.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {stats.map((stat) => <StatCard key={stat.key} stat={stat} />)}
            </div>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            {data.requests && (
              <Section
                title={t('tender.overview.requests', 'Заявки на тендер — {{n}}', { n: data.requests.total })}
                icon={ClipboardList}
                action={<Link to={requestsHref()} className="text-sm text-primary hover:underline">
                  {t('tender.overview.openRegistry', 'Открыть реестр')}
                </Link>}
              >
                <StatusChips counts={data.requests.by_status} dictionary={TENDER_REQUEST_STATUSES}
                  href={(status) => requestsHref(status)} />
              </Section>
            )}
            {data.tenders && (
              <Section
                title={t('tender.overview.tenders', 'Тендеры — {{n}}', { n: data.tenders.total })}
                icon={Gavel}
                action={<Link to={tendersHref()} className="text-sm text-primary hover:underline">
                  {t('tender.overview.openRegistry', 'Открыть реестр')}
                </Link>}
              >
                <StatusChips counts={data.tenders.by_status} dictionary={TENDER_STATUSES}
                  href={(status) => tendersHref({ status })} />
              </Section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
