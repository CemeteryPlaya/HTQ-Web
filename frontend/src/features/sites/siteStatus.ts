/** Статусы объекта (модуль «Объекты», 25.11): подписи и цвета. */
import type { SiteStatus } from '@/api/sites';

export const SITE_STATUSES: [SiteStatus, string][] = [
  ['active', 'Работы идут'],
  ['suspended', 'Приостановлен'],
  ['closed', 'Закрыт'],
];

export const STATUS_FALLBACK: Record<SiteStatus, string> = Object.fromEntries(SITE_STATUSES) as
  Record<SiteStatus, string>;

export const STATUS_TONE: Record<SiteStatus, string> = {
  active: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  suspended: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  closed: 'bg-muted text-muted-foreground',
};
