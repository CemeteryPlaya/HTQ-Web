/**
 * Отбор реестра кадровых документов: период по главной дате типа, вид,
 * регистрация, бухгалтерия (у премий и командировок, когда «Начисления»
 * включены), подразделение. Отбирает сервер (`GET <тип>?…`), и итоги реестра
 * считаются по всему отбору, а не по показанным строкам.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

import { fetchDepartments } from '@/api/hr';
import type { HrDocFilters as Filters } from '@/api/hrDocs';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';

import { kindOptions, type DocConfig } from './docConfig';

const SELECT = 'flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm';
const FIELD = 'grid gap-1 text-xs text-muted-foreground';

interface Props {
  config: DocConfig;
  filters: Filters;
  onChange: (next: Filters) => void;
  /** Тип передаётся в бухгалтерию и «Начисления» включены — отбор «Бухгалтерия». */
  payrollAvailable?: boolean;
}

export function HrDocsFilters({ config, filters, onChange, payrollAvailable = false }: Props) {
  const { t } = useTranslation();
  const departments = useQuery({
    queryKey: ['hr-docs-departments'], queryFn: fetchDepartments, enabled: config.perEmployee,
  });
  const kinds = kindOptions(config);
  const set = (patch: Partial<Filters>) => onChange({ ...filters, ...patch });
  const active = Boolean(filters.date_from || filters.date_to || filters.kind || filters.registered
    || filters.department_id || filters.payroll);
  const payroll = Boolean(config.payroll && payrollAvailable);

  return (
    // Полей у типов разное число (у премий — шесть): колонки подбираются сами
    // (auto-fit), а «Сбросить» — отдельной строкой, чтобы не сжимать поля.
    <div className="rounded-2xl border bg-card p-3" role="group" aria-label={t('hr.docs.filtersLabel', 'Отбор документов')}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] lg:items-end">
        <label className={FIELD}>
          {t('hr.docs.filterFrom', 'Дата с')}
          <DateInput value={filters.date_from ?? ''} onChange={(v) => set({ date_from: v || undefined })}
            className="h-9" />
        </label>
        <label className={FIELD}>
          {t('hr.docs.filterTo', 'по')}
          <DateInput value={filters.date_to ?? ''} onChange={(v) => set({ date_to: v || undefined })}
            className="h-9" />
        </label>
        {kinds.length > 0 && (
          <label className={FIELD}>
            {t('hr.docs.filterKind', 'Вид')}
            <select className={SELECT} value={filters.kind ?? ''}
              onChange={(e) => set({ kind: e.target.value || undefined })}>
              <option value="">{t('hr.docs.filterAnyKind', 'Все')}</option>
              {kinds.map((k) => <option key={k.code} value={k.code}>{t(k.labelKey, k.fallback)}</option>)}
            </select>
          </label>
        )}
        <label className={FIELD}>
          {t('hr.docs.filterRegistered', 'Регистрация')}
          <select className={SELECT} value={filters.registered ?? ''}
            onChange={(e) => set({ registered: (e.target.value || undefined) as Filters['registered'] })}>
            <option value="">{t('hr.docs.filterAnyRegistration', 'Все')}</option>
            <option value="yes">{t('hr.docs.filterRegisteredYes', 'С номером')}</option>
            <option value="no">{t('hr.docs.filterRegisteredNo', 'Без номера')}</option>
          </select>
        </label>
        {payroll && (
          <label className={FIELD}>
            {t('hr.docs.filterPayroll', 'Бухгалтерия')}
            <select className={SELECT} value={filters.payroll ?? ''}
              onChange={(e) => set({ payroll: (e.target.value || undefined) as Filters['payroll'] })}>
              <option value="">{t('hr.docs.filterAnyPayroll', 'Все')}</option>
              <option value="none">{t('hr.docs.filterPayrollNone', 'Не передано')}</option>
              <option value="handed">{t('hr.docs.filterPayrollHanded', 'Передано')}</option>
              <option value="accrued">{t('hr.docs.filterPayrollAccrued', 'Начислено')}</option>
            </select>
          </label>
        )}
        {config.perEmployee && (
          <label className={FIELD}>
            {t('hr.docs.filterDepartment', 'Подразделение')}
            <select className={SELECT} value={filters.department_id ?? ''}
              onChange={(e) => set({ department_id: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">{t('hr.docs.filterAnyDepartment', 'Все')}</option>
              {(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {active && (
        <div className="mt-2 flex justify-end">
          <Button type="button" size="sm" variant="ghost" className="gap-1"
            onClick={() => onChange({ state: filters.state, q: filters.q })}>
            <X className="h-3.5 w-3.5" aria-hidden />{t('hr.docs.filterReset', 'Сбросить')}
          </Button>
        </div>
      )}
    </div>
  );
}

export default HrDocsFilters;
