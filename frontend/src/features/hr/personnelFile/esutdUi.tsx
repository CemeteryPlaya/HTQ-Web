/**
 * Общие куски ЕСУТД для раздела «Трудовой договор» и реестра «ЕСУТД».
 *
 * `EsutdStatus` — срок одного события словами: «Внесено 05.03.2026»,
 * «Внести до 10.03.2026 · осталось 2 дн.», «Просрочено на 3 дн.». Сроки и
 * статус считает сервер (`backend/apps/hr/personnel_file/esutd.py`, рабочие
 * дни — по производственному календарю РК), экран только показывает.
 *
 * `EsutdMark` — «Внесено в ЕСУТД»: дата внесения (по умолчанию сегодня) и
 * сохранение. Интеграции с ЕСУТД нет — это отметка кадровика.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, CircleAlert, Clock3 } from 'lucide-react';

import type { EsutdState } from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { DateInput, fromIsoDate } from '@/components/ui/date-input';
import { cn } from '@/lib/utils';

import { todayIso } from './age';

export function EsutdStatus({ state, className }: { state: EsutdState; className?: string }) {
  const { t } = useTranslation();
  const deadline = fromIsoDate(state.deadline);
  if (state.status === 'registered') {
    return (
      <span className={cn('inline-flex items-center gap-1 text-xs',
        state.late ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400', className)}>
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {state.late
          ? t('hr.esutd.registeredLate', 'Внесено {{date}} — позже срока ({{deadline}})',
            { date: fromIsoDate(state.registered_at), deadline })
          : t('hr.esutd.registered', 'Внесено {{date}}', { date: fromIsoDate(state.registered_at) })}
      </span>
    );
  }
  if (state.status === 'overdue') {
    return (
      <span className={cn('inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400', className)}>
        <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t('hr.esutd.overdue', 'Просрочено на {{days}} дн. — срок был {{deadline}}', { days: state.days, deadline })}
      </span>
    );
  }
  const urgent = state.days <= 1;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs',
      urgent ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground', className)}>
      <Clock3 className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {state.days === 0
        ? t('hr.esutd.dueToday', 'Внести сегодня — последний день срока')
        : t('hr.esutd.due', 'Внести до {{deadline}} · осталось {{days}} дн.', { deadline, days: state.days })}
    </span>
  );
}

/** Кнопка «Внесено в ЕСУТД» → дата внесения → «Сохранить». */
export function EsutdMark({
  onSave, busy, label,
}: { onSave: (date: string) => void; busy: boolean; label?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayIso());
  if (!open) {
    return (
      <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs"
        onClick={() => { setDate(todayIso()); setOpen(true); }}>
        {label ?? t('hr.esutd.mark', 'Внесено в ЕСУТД')}
      </Button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <DateInput value={date} onChange={setDate} className="h-8 w-36"
        aria-label={t('hr.esutd.markDate', 'Дата внесения в ЕСУТД')} />
      <Button type="button" size="sm" className="h-8" disabled={busy || !date}
        onClick={() => { onSave(date); setOpen(false); }}>
        {t('common.save', 'Сохранить')}
      </Button>
      <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setOpen(false)}>
        {t('common.cancel', 'Отмена')}
      </Button>
    </span>
  );
}
