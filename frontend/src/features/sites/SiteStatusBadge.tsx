import { useTranslation } from 'react-i18next';

import type { SiteStatus } from '@/api/sites';
import { cn } from '@/lib/utils';

import { STATUS_FALLBACK, STATUS_TONE } from './siteStatus';

export function SiteStatusBadge({ status }: { status: SiteStatus }) {
  const { t } = useTranslation();
  return (
    <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', STATUS_TONE[status])}>
      {t(`sites.status.${status}`, STATUS_FALLBACK[status])}
    </span>
  );
}
