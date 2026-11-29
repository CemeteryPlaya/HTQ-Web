/**
 * Карточка позиции «Начислений»: снимок документа на день передачи, отметки
 * бухгалтера и журнал действий. Действия — у держателя `edit` на
 * `payroll.items`: «Отметить начисленным», «Снять отметку» (с комментарием),
 * авансовый отчёт по командировке (после выплаты аванса).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  PAYROLL_KEY, accruePayrollItems, fetchPayrollItem, payrollItemKey, settlePayrollItem,
  unaccruePayrollItem, type PayrollItemDetail,
} from '@/api/payroll';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { reportApiError } from '@/lib/apiError';

import { day, moment, money } from './format';

export function StatusBadge({ status }: { status: 'handed' | 'accrued' }) {
  const { t } = useTranslation();
  return status === 'accrued' ? (
    <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
      {t('payroll.status.accrued', 'Начислено')}
    </Badge>
  ) : (
    <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
      {t('payroll.status.handed', 'Ждёт начисления')}
    </Badge>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

function Settle({ item }: { item: PayrollItemDetail }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [amount, setAmount] = useState(item.actual_amount ?? '');
  const [date, setDate] = useState(item.report_date ?? '');
  useEffect(() => { setAmount(item.actual_amount ?? ''); setDate(item.report_date ?? ''); }, [item]);
  const save = useMutation({
    mutationFn: () => settlePayrollItem(item.id, {
      actual_amount: amount.replace(/\s/g, '').replace(',', '.'), report_date: date,
    }),
    onSuccess: (data) => {
      qc.setQueryData(payrollItemKey(item.id), data);
      qc.invalidateQueries({ queryKey: PAYROLL_KEY });
      toast.success(t('payroll.settled', 'Авансовый отчёт внесён'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  return (
    <div className="grid gap-2 rounded-xl border p-3">
      <p className="text-sm font-medium">{t('payroll.report', 'Авансовый отчёт')}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
        <label className="grid gap-1 text-xs text-muted-foreground">
          {t('payroll.actualAmount', 'Фактически израсходовано, ₸')}
          <Input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          {t('payroll.reportDate', 'Дата отчёта')}
          <DateInput value={date} onChange={(v) => setDate(v)} />
        </label>
        <Button size="sm" disabled={!amount || !date || save.isPending} onClick={() => save.mutate()}>
          {t('common.save', 'Сохранить')}
        </Button>
      </div>
    </div>
  );
}

interface Props {
  itemId: number | null;
  onClose: () => void;
}

export function PayrollItemDialog({ itemId, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: itemId ? payrollItemKey(itemId) : ['payroll', 'item', 'none'],
    queryFn: () => fetchPayrollItem(itemId as number),
    enabled: itemId != null,
  });
  const [comment, setComment] = useState('');
  const [undoing, setUndoing] = useState(false);
  useEffect(() => { setComment(''); setUndoing(false); }, [itemId]);

  const refresh = (data?: PayrollItemDetail) => {
    if (data && itemId) qc.setQueryData(payrollItemKey(itemId), data);
    qc.invalidateQueries({ queryKey: PAYROLL_KEY });
  };
  const accrue = useMutation({
    mutationFn: () => accruePayrollItems([itemId as number]),
    onSuccess: () => { refresh(); toast.success(t('payroll.accruedOne', 'Отмечено: начислено')); },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const unaccrue = useMutation({
    mutationFn: () => unaccruePayrollItem(itemId as number, comment.trim()),
    onSuccess: (data) => {
      refresh(data);
      setUndoing(false);
      toast.success(t('payroll.unaccrued', 'Отметка «начислено» снята'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const item = detail.data;
  return (
    <Dialog open={itemId != null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{item?.title ?? t('payroll.item', 'Позиция начислений')}</DialogTitle>
          <DialogDescription>
            {t('payroll.snapshotHint', 'Данные документа на день передачи в бухгалтерию.')}
          </DialogDescription>
        </DialogHeader>
        {detail.isLoading && <Skeleton className="h-40" />}
        {item && (
          <div className="grid gap-4">
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t('payroll.employee', 'Сотрудник')}>
                {item.employee_name}
                {item.personnel_number && (
                  <span className="ml-1 text-xs text-muted-foreground">
                    {t('hr.personnelFile.cover.personnelNumber', 'таб. № {{n}}', { n: item.personnel_number })}
                  </span>
                )}
              </Field>
              <Field label={t('payroll.department', 'Подразделение')}>{item.department_name}</Field>
              <Field label={t('payroll.regNumber', 'Регистрационный номер')}>{item.reg_number}</Field>
              <Field label={t('payroll.month', 'Месяц начисления')}>{item.month_label}</Field>
              <Field label={t('payroll.amount', 'Сумма')}>
                {item.amount ? money(item.amount) : t('payroll.noAmount', 'считает бухгалтерия')}
                <span className="ml-1 text-xs text-muted-foreground">{item.direction_label.toLowerCase()}</span>
              </Field>
              <Field label={t('payroll.statusLabel', 'Статус')}><StatusBadge status={item.status} /></Field>
              <Field label={t('payroll.handedOver', 'Передал')}>
                {[item.handed_over_by_name, moment(item.handed_over_at)].filter(Boolean).join(' · ')}
              </Field>
              <Field label={t('payroll.accruedBy', 'Начислил')}>
                {[item.accrued_by_name, moment(item.accrued_at)].filter(Boolean).join(' · ')}
              </Field>
              {item.settlable && (
                <Field label={t('payroll.report', 'Авансовый отчёт')}>
                  {item.actual_amount != null
                    ? `${money(item.actual_amount)} · ${day(item.report_date)}`
                    : t('payroll.noReport', 'ещё не внесён')}
                </Field>
              )}
            </dl>

            {item.can_edit && item.settlable && item.status === 'accrued' && <Settle item={item} />}

            {item.can_edit && item.status === 'accrued' && undoing && (
              <div className="grid gap-2 rounded-xl border border-destructive/30 p-3">
                <label className="grid gap-1 text-sm">
                  <span className="font-medium">{t('payroll.unaccrueReason', 'Почему снимаете отметку')}</span>
                  <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} />
                </label>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setUndoing(false)}>
                    {t('common.cancel', 'Отмена')}
                  </Button>
                  <Button size="sm" variant="destructive" disabled={comment.trim().length < 3 || unaccrue.isPending}
                    onClick={() => unaccrue.mutate()}>
                    {t('payroll.unaccrue', 'Снять отметку')}
                  </Button>
                </div>
              </div>
            )}

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">{t('payroll.events', 'Журнал')}</h3>
              <ol className="grid gap-1.5 text-sm">
                {item.events.map((event) => (
                  <li key={event.id} className="flex flex-wrap gap-x-2 text-muted-foreground">
                    <span className="tabular-nums">{moment(event.at)}</span>
                    <span className="text-foreground">{event.kind_label}</span>
                    {event.actor_name && <span>· {event.actor_name}</span>}
                    {event.comment && <span>· «{event.comment}»</span>}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
        <DialogFooter className="gap-2">
          {item?.can_edit && item.status === 'handed' && (
            <Button disabled={accrue.isPending} onClick={() => accrue.mutate()}>
              {t('payroll.accrue', 'Отметить начисленным')}
            </Button>
          )}
          {item?.can_edit && item.status === 'accrued' && !undoing && (
            <Button variant="outline" onClick={() => setUndoing(true)}>
              {t('payroll.unaccrue', 'Снять отметку')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>{t('common.close', 'Закрыть')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default PayrollItemDialog;
