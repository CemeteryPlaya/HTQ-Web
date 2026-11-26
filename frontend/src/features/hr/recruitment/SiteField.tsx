/**
 * «Объект» заявки на подбор и вакансии (26.11): где будет работать принятый —
 * центральный офис или объект проекта. Закрытые объекты не предлагаются (на
 * них не набирают), но уже выбранный закрытый остаётся виден. Модуль «Задачи»
 * у компании выключен — объектов нет, поля нет.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { fetchWorkSites } from '@/api/hr';
import { Label } from '@/components/ui/label';

const SELECT = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

export function SiteField({ id, value, onChange }: {
  id: string;
  /** id объекта строкой; '' — центральный офис. */
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const sites = useQuery({ queryKey: ['hr-work-sites'], queryFn: fetchWorkSites, staleTime: 60_000 });
  if (sites.data && !sites.data.available) return null;
  const items = (sites.data?.items ?? [])
    .filter((site) => site.status !== 'closed' || String(site.id) === value);

  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{t('hr.recruitment.request.site', 'Где работать')}</Label>
      <select id={id} className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('hr.recruitment.request.office', 'Центральный офис')}</option>
        {items.map((site) => (
          <option key={site.id} value={String(site.id)}>
            {[site.name, site.region].filter(Boolean).join(' · ')}
          </option>
        ))}
      </select>
    </div>
  );
}

export default SiteField;
