/**
 * Поле секции Т-2 — один вид для обеих форм, которые их правят
 * (`CardT2SectionDialog` и `EmployeeFormDialog`): текст, деньги, дата или
 * выбор из списка (`FieldSpec.kind === 'select'`, варианты — коды бэкенда).
 *
 * Список — нативный `<select>`, а не Radix Select: он работает с `<Label
 * htmlFor>` как обычное поле формы и проверяется в тестах `getByLabelText`.
 * Пустой вариант — «не указано»: значение уходит `null`, как у пустого поля.
 */
import { useTranslation } from 'react-i18next';

import type { FieldSpec } from '@/components/hr/cardT2Fields';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface Props {
  id: string;
  field: FieldSpec;
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  invalid?: boolean;
}

export function T2FieldInput({ id, field, value, onChange, readOnly = false, invalid = false }: Props) {
  const { t } = useTranslation();
  if (field.kind === 'select') {
    return (
      <select
        id={id}
        value={value}
        disabled={readOnly}
        aria-invalid={invalid}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'flex h-10 min-h-[44px] w-full rounded-md border border-input bg-background px-3 py-2 text-base',
          'ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-10 md:text-sm',
        )}
      >
        <option value="">{t('hr.pages.employees.options.none', '— не указано —')}</option>
        {field.options?.map((option) => (
          <option key={option.value} value={option.value}>
            {t(option.labelKey, option.labelFallback)}
          </option>
        ))}
      </select>
    );
  }
  return (
    <Input
      id={id}
      type={field.kind === 'date' ? 'date' : 'text'}
      inputMode={field.kind === 'money' ? 'decimal' : undefined}
      readOnly={readOnly}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={invalid}
    />
  );
}

export default T2FieldInput;
