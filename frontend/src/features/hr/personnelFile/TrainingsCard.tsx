/**
 * Раздел «Обучение» личного дела — повышение квалификации, переподготовка,
 * обучение (раздел 5 Т-2) с деньгами (учёт по запросу ФД, этап C;
 * `/employees/<id>/trainings`).
 *
 * Сведения и договор обучения ведёт тот, кто ведёт анкету Т-2
 * (`hr.employees.family`); стоимость, оплату, счёт в «Закупках и оплатах»,
 * сумму к возмещению и передачу в бухгалтерию видит и правит только держатель
 * права «Зарплата и премия» — без него сервер денег не отдаёт (`money_hidden`).
 *
 * Возмещение (ст. 118 ТК РК) — доля компании пропорционально недоработанному
 * сроку отработки; удержание при увольнении (ст. 115: не больше 50 % зарплаты
 * в месяц) и возмещение работнику кадровик передаёт в «Начисления» сам.
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { GraduationCap, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';

import {
  createTraining, deleteTraining, fetchTrainings, handOverTraining, patchTraining,
  refreshTrainingInvoice, trainingsKey, withdrawTraining,
  type Training, type TrainingBody, type TrainingPayroll,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DateInput, fromIsoDate } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

const SELECT = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

const money = (value: string | null | undefined) =>
  value == null || value === '' ? '' : `${Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₸`;

const thisMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

/** Поля формы — строки; пустая строка у даты и суммы уходит `null`. */
type Form = Record<keyof TrainingBody, string>;

const FIELDS: (keyof TrainingBody)[] = [
  'course', 'organization', 'date_from', 'date_to', 'document', 'note',
  'agreement_number', 'agreement_date', 'workoff_from', 'workoff_to', 'refund_rule',
  'cost', 'payer', 'company_share', 'payment', 'bpp_invoice_number',
];
const MONEY: (keyof TrainingBody)[] = ['cost', 'payer', 'company_share', 'payment', 'bpp_invoice_number'];
const NULLABLE: (keyof TrainingBody)[] = [
  'date_from', 'date_to', 'agreement_date', 'workoff_from', 'workoff_to', 'cost', 'bpp_invoice_number',
];

function formOf(training: Training | null): Form {
  const value = (key: keyof TrainingBody): string => {
    if (!training) return { refund_rule: 'pro_rata', payer: 'company', company_share: '100', payment: 'none' }[key as string] ?? '';
    if (key === 'bpp_invoice_number') return training.invoice?.number ?? '';
    const raw = (training as unknown as Record<string, unknown>)[key];
    return raw == null ? '' : String(raw);
  };
  return Object.fromEntries(FIELDS.map((key) => [key, value(key)])) as Form;
}

/** Тело запроса: только изменённые поля (у новой записи — все заполненные);
 *  деньги — только тому, кто вправе их писать. */
function bodyOf(form: Form, initial: Form, isNew: boolean, editsMoney: boolean): TrainingBody {
  const body: TrainingBody = {};
  for (const key of FIELDS) {
    if (!editsMoney && MONEY.includes(key)) continue;
    let value = form[key].trim();
    if (key === 'cost' || key === 'company_share') value = value.replace(/\s/g, '').replace(',', '.');
    if (!isNew && value === initial[key].trim()) continue;
    if (isNew && value === '') continue;
    body[key] = value === '' && NULLABLE.includes(key) ? null : value;
  }
  return body;
}

function TrainingDialog({
  employeeId, training, open, editsMoney, seesMoney, onClose,
}: {
  employeeId: number; training: Training | null; open: boolean; editsMoney: boolean;
  seesMoney: boolean; onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const initial = useMemo(() => formOf(training), [training]);
  const [form, setForm] = useState(initial);
  useEffect(() => { if (open) setForm(initial); }, [open, initial]);
  const set = (key: keyof TrainingBody) => (value: string) => setForm((prev) => ({ ...prev, [key]: value }));

  const save = useMutation({
    mutationFn: () => {
      const body = bodyOf(form, initial, training == null, editsMoney);
      return training ? patchTraining(employeeId, training.id, body) : createTraining(employeeId, body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: trainingsKey(employeeId) });
      toast.success(t('hr.trainings.saved', 'Сохранено'));
      onClose();
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const field = (key: keyof TrainingBody, label: string, kind: 'text' | 'date' | 'money' = 'text',
    placeholder?: string) => (
    <label className="grid gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {kind === 'date'
        ? <DateInput value={form[key]} onChange={set(key)} aria-label={label} />
        : <Input value={form[key]} inputMode={kind === 'money' ? 'decimal' : undefined}
            placeholder={placeholder} onChange={(e) => set(key)(e.target.value)} />}
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {training ? training.course : t('hr.trainings.new', 'Новое обучение')}
          </DialogTitle>
          <DialogDescription>
            {t('hr.trainings.dialogHint', 'Сведения попадут в раздел 5 личной карточки Т-2.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">{field('course', t('hr.trainings.course', 'Курс, программа *'))}</div>
          {field('organization', t('hr.trainings.organization', 'Учебная организация'))}
          {field('document', t('hr.trainings.document', 'Документ (сертификат, свидетельство)'))}
          {field('date_from', t('hr.trainings.dateFrom', 'Обучение с'), 'date')}
          {field('date_to', t('hr.trainings.dateTo', 'по'), 'date')}
        </div>

        <section className="grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-2" aria-label={t('hr.trainings.agreement', 'Договор обучения')}>
          <h4 className="text-sm font-semibold sm:col-span-2">{t('hr.trainings.agreement', 'Договор обучения')}</h4>
          {field('agreement_number', t('hr.trainings.agreementNumber', 'Номер договора'))}
          {field('agreement_date', t('hr.trainings.agreementDate', 'Дата договора'), 'date')}
          {field('workoff_from', t('hr.trainings.workoffFrom', 'Отработка с'), 'date')}
          {field('workoff_to', t('hr.trainings.workoffTo', 'Отработка по'), 'date')}
          <label className="grid gap-1.5 text-sm sm:col-span-2">
            <span className="font-medium">{t('hr.trainings.refundRule', 'Возмещение затрат при увольнении')}</span>
            <select className={SELECT} value={form.refund_rule} onChange={(e) => set('refund_rule')(e.target.value)}>
              <option value="pro_rata">{t('hr.trainings.refundProRata', 'Пропорционально недоработанному сроку')}</option>
              <option value="none">{t('hr.trainings.refundNone', 'Не возмещается')}</option>
            </select>
          </label>
        </section>

        {seesMoney && (
          <section className="grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-2" aria-label={t('hr.trainings.money', 'Стоимость и оплата')}>
            <h4 className="text-sm font-semibold sm:col-span-2">{t('hr.trainings.money', 'Стоимость и оплата')}</h4>
            <fieldset disabled={!editsMoney} className="contents">
              {field('cost', t('hr.trainings.cost', 'Стоимость, ₸'), 'money')}
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium">{t('hr.trainings.payer', 'Кто платит')}</span>
                <select className={SELECT} value={form.payer} onChange={(e) => set('payer')(e.target.value)}>
                  <option value="company">{t('hr.trainings.payerCompany', 'Компания')}</option>
                  <option value="employee">{t('hr.trainings.payerEmployee', 'Работник')}</option>
                  <option value="shared">{t('hr.trainings.payerShared', 'Компания и работник')}</option>
                </select>
              </label>
              {form.payer === 'shared' && field('company_share', t('hr.trainings.companyShare', 'Доля компании, %'), 'money')}
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium">{t('hr.trainings.payment', 'Способ оплаты')}</span>
                <select className={SELECT} value={form.payment} onChange={(e) => set('payment')(e.target.value)}>
                  <option value="none">{t('hr.trainings.paymentNone', 'Без оплаты')}</option>
                  <option value="invoice">{t('hr.trainings.paymentInvoice', 'Счёт учебного центра')}</option>
                  <option value="accountable">{t('hr.trainings.paymentAccountable', 'Через подотчёт')}</option>
                  <option value="reimbursement">{t('hr.trainings.paymentReimbursement', 'Возмещение работнику')}</option>
                </select>
              </label>
              {form.payment === 'invoice'
                && field('bpp_invoice_number', t('hr.trainings.invoice', 'Счёт в «Закупках и оплатах»'), 'text', 'СЧ-ГГГГ-NNNNNN')}
            </fieldset>
          </section>
        )}

        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">{t('hr.trainings.note', 'Примечание')}</span>
          <Textarea rows={2} value={form.note} onChange={(e) => set('note')(e.target.value)} />
        </label>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>{t('common.cancel', 'Отмена')}</Button>
          <Button disabled={!form.course.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? t('common.saving', 'Сохранение…') : t('common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PayrollLine({
  label, item, canEdit, onWithdraw,
}: { label: string; item: TrainingPayroll; canEdit: boolean; onWithdraw: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className={cn('rounded-md px-2 py-0.5 font-medium', item.status === 'accrued'
        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>
        {item.status === 'accrued' ? t('hr.docs.payrollAccrued', 'Начислено') : t('hr.docs.payrollWaiting', 'Ждёт начисления')}
      </span>
      <span>{label} · {item.month_label} · {money(item.amount)}</span>
      {item.status === 'handed' && canEdit && (
        <Button size="sm" variant="ghost" className="h-7" onClick={onWithdraw}>
          {t('hr.docs.payrollWithdraw', 'Отозвать')}
        </Button>
      )}
    </div>
  );
}

function TrainingRow({
  employeeId, training, canEdit, editsMoney, onEdit,
}: { employeeId: number; training: Training; canEdit: boolean; editsMoney: boolean; onEdit: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [month, setMonth] = useState(thisMonth);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: trainingsKey(employeeId) });
  const fail = (err: unknown) => reportApiError(err, t('hr.common.unknownError'));

  const remove = useMutation({ mutationFn: () => deleteTraining(employeeId, training.id), onSuccess: refresh, onError: fail });
  const invoice = useMutation({ mutationFn: () => refreshTrainingInvoice(employeeId, training.id), onSuccess: refresh, onError: fail });
  const handOver = useMutation({
    mutationFn: (purpose: 'reimbursement' | 'refund') => handOverTraining(employeeId, training.id, purpose, month),
    onSuccess: () => { refresh(); toast.success(t('hr.trainings.handed', 'Передано в бухгалтерию')); },
    onError: fail,
  });
  const withdraw = useMutation({
    mutationFn: (purpose: 'reimbursement' | 'refund') => withdrawTraining(employeeId, training.id, purpose),
    onSuccess: refresh, onError: fail,
  });

  const dates = [fromIsoDate(training.date_from ?? ''), fromIsoDate(training.date_to ?? '')].filter(Boolean).join(' – ');
  const payroll = training.payroll;
  const canPayroll = editsMoney && training.payroll_available;
  const reimbursable = canPayroll && training.payment === 'reimbursement' && !payroll?.reimbursement
    && Number(training.company_cost ?? 0) > 0;
  const refundable = canPayroll && training.refund?.dismissed && Number(training.refund.amount) > 0
    && !payroll?.refund;

  return (
    <li className="grid gap-1.5 rounded-xl border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-medium">{training.course}</div>
          <div className="text-xs text-muted-foreground">
            {[training.organization, dates, training.document].filter(Boolean).join(' · ')}
          </div>
        </div>
        {canEdit && (
          <div className="flex gap-1">
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={t('hr.trainings.edit', 'Изменить')} onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            {confirmDelete ? (
              <Button size="sm" variant="destructive" className="h-8" disabled={remove.isPending} onClick={() => remove.mutate()}>
                {t('common.delete', 'Удалить')}
              </Button>
            ) : (
              <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={t('common.delete', 'Удалить')}
                onClick={() => setConfirmDelete(true)}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        )}
      </div>
      {(training.agreement_number || training.workoff_from) && (
        <div className="text-xs">
          {training.agreement_number && t('hr.trainings.agreementLine', 'Договор обучения № {{n}}', { n: training.agreement_number })}
          {training.agreement_date && ` ${t('hr.trainings.from', 'от')} ${fromIsoDate(training.agreement_date)}`}
          {training.workoff_from && training.workoff_to && (
            <span className="text-muted-foreground">
              {' · '}{t('hr.trainings.workoffLine', 'отработка {{from}} – {{to}}',
                { from: fromIsoDate(training.workoff_from), to: fromIsoDate(training.workoff_to) })}
            </span>
          )}
        </div>
      )}
      {!training.money_hidden && (
        <div className="grid gap-1 text-xs">
          {training.cost != null && (
            <div>
              {t('hr.trainings.costLine', 'Стоимость {{cost}} · оплачивает: {{payer}}', { cost: money(training.cost), payer: training.payer_label?.toLowerCase() })}
              {training.payer === 'shared' && ` (${t('hr.trainings.companyPart', 'компания {{share}} %', { share: Number(training.company_share) })})`}
              {training.payment !== 'none' && ` · ${training.payment_label?.toLowerCase()}`}
            </div>
          )}
          {training.invoice && (
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {t('hr.trainings.invoiceLine', 'Счёт {{n}}', { n: training.invoice.number })}
                {' — '}
                {training.invoice.status
                  ? `${training.invoice.status_label}${training.invoice.paid ? `, ${t('hr.trainings.paid', 'оплачено')} ${money(training.invoice.paid)}` : ''}`
                  : t('hr.trainings.invoiceUnchecked', 'статус не проверен')}
              </span>
              <Button size="sm" variant="ghost" className="h-7 gap-1" disabled={invoice.isPending} onClick={() => invoice.mutate()}>
                <RefreshCw className="h-3 w-3" aria-hidden />{t('hr.trainings.refreshInvoice', 'Обновить статус')}
              </Button>
            </div>
          )}
          {training.refund && Number(training.refund.amount) > 0 && (
            <div className="font-medium text-amber-700 dark:text-amber-300">
              {training.refund.dismissed
                ? t('hr.trainings.refundDismissed', 'К возмещению при увольнении {{on}}: {{amount}}',
                  { on: fromIsoDate(training.refund.on), amount: money(training.refund.amount) })
                : t('hr.trainings.refundToday', 'Если уволится сегодня, возмещает {{amount}}',
                  { amount: money(training.refund.amount) })}
            </div>
          )}
          {payroll?.reimbursement && (
            <PayrollLine label={t('hr.trainings.reimbursement', 'Возмещение работнику')} item={payroll.reimbursement}
              canEdit={Boolean(editsMoney)} onWithdraw={() => withdraw.mutate('reimbursement')} />
          )}
          {payroll?.refund && (
            <PayrollLine label={t('hr.trainings.deduction', 'Удержание')} item={payroll.refund}
              canEdit={Boolean(editsMoney)} onWithdraw={() => withdraw.mutate('refund')} />
          )}
          {(reimbursable || refundable) && (
            <div className="flex flex-wrap items-end gap-2 pt-1">
              <label className="grid gap-1 text-muted-foreground">
                {t('hr.docs.payrollMonthLabel', 'Месяц начисления')}
                <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-8 w-36" />
              </label>
              {reimbursable && (
                <Button size="sm" className="h-8" disabled={handOver.isPending} onClick={() => handOver.mutate('reimbursement')}>
                  {t('hr.trainings.handOverReimbursement', 'Передать возмещение в бухгалтерию')}
                </Button>
              )}
              {refundable && (
                <Button size="sm" className="h-8" disabled={handOver.isPending} onClick={() => handOver.mutate('refund')}>
                  {t('hr.trainings.handOverRefund', 'Передать удержание в бухгалтерию')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {training.note && <div className="whitespace-pre-line text-xs text-muted-foreground">{training.note}</div>}
    </li>
  );
}

export function TrainingsCard({ employeeId, canEdit }: { employeeId: number; canEdit: boolean }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: trainingsKey(employeeId), queryFn: () => fetchTrainings(employeeId) });
  const [editing, setEditing] = useState<Training | null>(null);
  const [creating, setCreating] = useState(false);
  const data = query.data;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="grid gap-1.5">
          <CardTitle className="flex items-center gap-2 text-base">
            <GraduationCap className="h-4 w-4 text-primary" />
            {t('hr.trainings.title', 'Повышение квалификации и обучение')}
          </CardTitle>
          <CardDescription>
            {data?.sees_money
              ? t('hr.trainings.hintMoney', 'Раздел 5 личной карточки Т-2. Возмещение при увольнении — пропорционально недоработанному сроку по договору обучения (ст. 118 ТК РК); удержание из зарплаты — не больше 50 % в месяц (ст. 115).')
              : t('hr.trainings.hint', 'Раздел 5 личной карточки Т-2. Стоимость и оплату видит держатель права «Зарплата и премия».')}
          </CardDescription>
        </div>
        {canEdit && (
          <Button size="sm" className="gap-1.5" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" />{t('hr.trainings.add', 'Добавить')}
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {query.isLoading && <Skeleton className="h-24" />}
        {query.isError && (
          <p className="text-sm text-destructive">{t('hr.trainings.loadError', 'Не удалось загрузить обучение')}</p>
        )}
        {data && data.items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('hr.trainings.empty', 'Сведений об обучении нет')}</p>
        )}
        {data && data.items.length > 0 && (
          <ul className="grid gap-2">
            {data.items.map((training) => (
              <TrainingRow key={training.id} employeeId={employeeId} training={training} canEdit={canEdit}
                editsMoney={data.edits_money} onEdit={() => setEditing(training)} />
            ))}
          </ul>
        )}
      </CardContent>
      <TrainingDialog employeeId={employeeId} training={editing} open={creating || editing != null}
        editsMoney={Boolean(data?.edits_money)} seesMoney={Boolean(data?.sees_money)}
        onClose={() => { setCreating(false); setEditing(null); }} />
    </Card>
  );
}

export default TrainingsCard;
