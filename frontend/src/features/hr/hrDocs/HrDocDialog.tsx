/**
 * Карточка кадрового документа в диалоге: создать, посмотреть, изменить,
 * отправить на согласование, удалить. Поля — из `docConfig.ts`.
 *
 * Правка возможна, пока документ правится (`editable`: черновик или «на
 * доработке») и у вызывающего есть `edit` на узле типа; на согласовании и
 * после решения форма только для чтения — тот же замок, что на сервере
 * (`assert_editable`, 409). У графика отпусков ниже полей — его строки.
 *
 * Регистрация (учёт по запросу ФД, `RegistrationBlock`): номер «12-к» в
 * журнале типа ставит кадровик у утверждённого документа; зарегистрированный
 * документ не правится, пока регистрацию не аннулирует руководитель.
 * Бухгалтерия (`PayrollBlock`, этап B): премию и командировку кадровик
 * передаёт в «Начисления» за месяц и может отозвать, пока не начислено.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';

import { fetchDepartments, fetchEmployees, fetchPositions } from '@/api/hr';
import {
  addScheduleLine, annulHrDocRegistration, createHrDoc, deleteHrDoc, deleteScheduleLine,
  employeeHrDocsKey, handOverHrDoc, hrDocKey, hrDocsKey, patchHrDoc, registerHrDoc, submitHrDoc,
  withdrawHrDocPayroll, type HrDoc, type HrDocList,
} from '@/api/hrDocs';
import { SubjectProcesses } from '@/components/signoff/SubjectProcesses';
import { SubmitForApproval } from '@/components/signoff/SubmitForApproval';
import { Button } from '@/components/ui/button';
import { DateInput, fromIsoDate } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';
import type { Employee } from '@/types/hr';

import {
  bodyFromForm, formFromDoc, missingRequired, money, type DocConfig, type FieldDef,
} from './docConfig';
import { VacationGantt } from './VacationGantt';

const SELECT = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-70';

interface Option { value: string; label: string }

function FieldInput({
  field, value, onChange, disabled, options,
}: {
  field: FieldDef;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  options: Record<string, Option[]>;
}) {
  const { t } = useTranslation();
  const id = `hrdoc-${field.name}`;
  const placeholder = t('hr.docs.choose', '— выберите —');
  switch (field.kind) {
    case 'select':
      return (
        <select id={id} className={SELECT} value={value} disabled={disabled}
          onChange={(e) => onChange(e.target.value)}>
          {/* Ключ варианта — по полю: код `annual` у премии «Годовая», у
              отпуска «Ежегодный оплачиваемый». */}
          {field.options?.map(([code, fallback]) => (
            <option key={code} value={code}>
              {t(`${field.label.replace('.fields.', '.options.')}.${code}`, fallback)}
            </option>
          ))}
        </select>
      );
    case 'employee':
    case 'position':
    case 'department':
      return (
        <select id={id} className={SELECT} value={value} disabled={disabled}
          onChange={(e) => onChange(e.target.value)}>
          <option value="">{placeholder}</option>
          {(options[field.kind] ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case 'date':
      return <DateInput id={id} value={value} onChange={onChange} disabled={disabled} />;
    case 'textarea':
      return <Textarea id={id} rows={2} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
    case 'money':
    case 'year':
      return <Input id={id} inputMode="decimal" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <Input id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** Строки графика отпусков: кто, с какого по какое, сколько дней. Вид —
 *  диаграмма Ганта по отделам (по умолчанию) или прежний список; строка
 *  добавления видна в обоих, клик по пустому месту диаграммы её заполняет. */
function ScheduleLines({
  doc, editable, employees, staff, onChanged,
}: { doc: HrDoc; editable: boolean; employees: Option[]; staff: Employee[]; onChanged: (doc: HrDoc) => void }) {
  const { t } = useTranslation();
  const [view, setView] = useState<'gantt' | 'list'>('gantt');
  const [line, setLine] = useState({ employee_id: '', date_from: '', date_to: '' });
  // Клик по диаграмме: фокус — на «Добавить», когда кнопка уже включена.
  const [focusAdd, setFocusAdd] = useState(0);
  const addButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusAdd > 0) addButton.current?.focus();
  }, [focusAdd]);
  const add = useMutation({
    mutationFn: () => addScheduleLine(doc.id, {
      employee_id: Number(line.employee_id), date_from: line.date_from, date_to: line.date_to,
    }),
    onSuccess: (updated) => { onChanged(updated); setLine({ employee_id: '', date_from: '', date_to: '' }); },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const remove = useMutation({
    mutationFn: (lineId: number) => deleteScheduleLine(doc.id, lineId),
    onSuccess: onChanged,
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const lines = doc.lines ?? [];
  const year = Number(doc.year);
  const emptyText = (
    <p className="text-sm text-muted-foreground">{t('hr.docs.noLines', 'Строк пока нет — добавьте отпуска сотрудников.')}</p>
  );
  const viewButton = (key: 'gantt' | 'list', label: string) => (
    <Button type="button" size="sm" variant={view === key ? 'secondary' : 'ghost'} className="h-7 px-2.5"
      aria-pressed={view === key} onClick={() => setView(key)}>
      {label}
    </Button>
  );

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={t('hr.docs.scheduleLines', 'Строки графика')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{t('hr.docs.scheduleLines', 'Строки графика')}</h4>
        <div role="group" aria-label={t('hr.docs.vacationGantt.viewLabel', 'Вид графика')}
          className="inline-flex gap-1 rounded-md border p-0.5">
          {viewButton('gantt', t('hr.docs.vacationGantt.viewGantt', 'Гант'))}
          {viewButton('list', t('hr.docs.vacationGantt.viewList', 'Список'))}
        </div>
      </div>
      {view === 'gantt' && Number.isFinite(year) && year > 0 ? (
        lines.length === 0 && !editable ? emptyText : (
          <VacationGantt year={year} lines={lines} staff={staff} editable={editable}
            onAddAt={(employeeId, from, to) => {
              setLine({ employee_id: String(employeeId), date_from: from, date_to: to });
              setFocusAdd((n) => n + 1);
            }} />
        )
      ) : lines.length === 0 ? emptyText : (
        <ul className="divide-y rounded-lg border text-sm">
          {lines.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="min-w-0">
                <span className="font-medium">{row.employee_name}</span>
                <span className="text-muted-foreground">
                  {' '}· {fromIsoDate(row.date_from)}–{fromIsoDate(row.date_to)} ({row.days} {t('hr.docs.daysShort', 'дн.')})
                </span>
              </span>
              {editable && (
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7"
                  aria-label={t('hr.docs.removeLine', 'Убрать строку')}
                  disabled={remove.isPending} onClick={() => remove.mutate(row.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem_auto] sm:items-end">
          <select className={SELECT} value={line.employee_id}
            aria-label={t('hr.docs.fields.employee', 'Сотрудник')}
            onChange={(e) => setLine({ ...line, employee_id: e.target.value })}>
            <option value="">{t('hr.docs.choose', '— выберите —')}</option>
            {employees.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <DateInput value={line.date_from} onChange={(v) => setLine({ ...line, date_from: v })}
            aria-label={t('hr.docs.fields.dateFrom', 'С')} />
          <DateInput value={line.date_to} onChange={(v) => setLine({ ...line, date_to: v })}
            aria-label={t('hr.docs.fields.dateTo', 'По (включительно)')} />
          <Button ref={addButton} type="button" size="sm"
            disabled={add.isPending || !line.employee_id || !line.date_from || !line.date_to}
            onClick={() => add.mutate()}>
            {t('hr.docs.addLine', 'Добавить')}
          </Button>
        </div>
      )}
    </section>
  );
}

type ListFlags = Pick<HrDocList, 'can_create' | 'can_edit' | 'can_delete' | 'can_register'
  | 'can_register_manual' | 'sees_salary' | 'edits_salary'>;

/** Регистрация ждёт утверждения: номера нет, кадровик вправе его поставить,
 *  но документ согласуемый и ещё не утверждён. */
const registrationWaits = (config: DocConfig, doc: HrDoc, list: ListFlags) =>
  !doc.registration && list.can_register && config.approvable && doc.approval_state !== 'approved';

/** Передача в бухгалтерию ждёт утверждения — та же ветка, что в `PayrollBlock`. */
const payrollWaits = (config: DocConfig, doc: HrDoc, list: ListFlags) =>
  Boolean(config.payroll && doc.payroll_available) && !doc.payroll && list.can_edit
  && doc.approval_state !== 'approved';

/** Регистрационный номер «12-к» (учёт по запросу ФД): ставит кадровик у
 *  утверждённого документа (поощрение — в любой момент); номер вручную,
 *  задним числом и аннулирование — руководитель кадровой службы. */
function RegistrationBlock({
  config, doc, list, onChanged,
}: { config: DocConfig; doc: HrDoc; list: ListFlags; onChanged: (doc: HrDoc) => void }) {
  const { t } = useTranslation();
  const [manual, setManual] = useState(false);
  const [regDate, setRegDate] = useState('');
  const [seq, setSeq] = useState('');
  const [annulling, setAnnulling] = useState(false);
  const [reason, setReason] = useState('');
  const register = useMutation({
    mutationFn: () => registerHrDoc(config.key, doc.id, {
      ...(manual && regDate ? { reg_date: regDate } : {}),
      ...(manual && seq ? { seq: Number(seq) } : {}),
    }),
    onSuccess: (saved) => {
      onChanged(saved);
      setManual(false);
      toast.success(t('hr.docs.registered', 'Зарегистрирован: {{label}}', { label: saved.registration?.label ?? '' }));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const annul = useMutation({
    mutationFn: () => annulHrDocRegistration(config.key, doc.id, reason.trim()),
    onSuccess: (saved) => {
      onChanged(saved);
      setAnnulling(false);
      setReason('');
      toast.success(t('hr.docs.annulled', 'Регистрация аннулирована'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const registration = doc.registration;
  const ready = config.approvable ? doc.approval_state === 'approved' : true;
  if (!registration && !list.can_register) return null;

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={t('hr.docs.registrationLabel', 'Регистрация')}>
      <h4 className="text-sm font-semibold">{t('hr.docs.registrationLabel', 'Регистрация')}</h4>
      {registration ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <span className="rounded-md bg-primary/10 px-2 py-0.5 font-mono font-semibold text-primary">
            {registration.number}
          </span>
          <span>{registration.label}</span>
          <span className="text-xs text-muted-foreground">{registration.journal_title}</span>
          {list.can_register_manual && !annulling && (
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setAnnulling(true)}>
              {t('hr.docs.annul', 'Аннулировать регистрацию')}
            </Button>
          )}
          {annulling && (
            <div className="flex w-full flex-wrap items-center gap-2">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} className="h-9 flex-1"
                placeholder={t('hr.docs.annulReason', 'Причина — останется в журнале')}
                aria-label={t('hr.docs.annulReason', 'Причина — останется в журнале')} />
              <Button size="sm" variant="destructive" disabled={annul.isPending || reason.trim().length < 3}
                onClick={() => annul.mutate()}>
                {t('hr.docs.annulConfirm', 'Аннулировать')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAnnulling(false)}>{t('common.cancel', 'Отмена')}</Button>
            </div>
          )}
        </div>
      ) : ready ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={register.isPending} onClick={() => register.mutate()}>
              {t('hr.docs.register', 'Зарегистрировать')}
            </Button>
            {list.can_register_manual && (
              <Button size="sm" variant="ghost" aria-expanded={manual} onClick={() => setManual((v) => !v)}>
                {t('hr.docs.registerManual', 'Номер или дату — вручную')}
              </Button>
            )}
          </div>
          {manual && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1 text-xs text-muted-foreground">
                {t('hr.docs.regDate', 'Дата регистрации')}
                <div className="w-36"><DateInput value={regDate} onChange={setRegDate} /></div>
              </label>
              <label className="grid gap-1 text-xs text-muted-foreground">
                {t('hr.docs.regSeq', 'Номер в журнале')}
                <Input value={seq} onChange={(e) => setSeq(e.target.value.replace(/\D/g, ''))}
                  inputMode="numeric" className="h-10 w-28" />
              </label>
              <p className="basis-full text-xs text-muted-foreground">
                {t('hr.docs.registerManualHint', 'Для переноса бумажного журнала: пусто — следующий номер и сегодняшняя дата.')}
              </p>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('hr.docs.registerAfterApproval', 'Номер присваивается после утверждения документа.')}
        </p>
      )}
    </section>
  );
}

/** Текущий месяц `ГГГГ-ММ` — месяц начисления по умолчанию. */
const thisMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

/** Бухгалтерия («Начисления», этап B): утверждённую премию или командировку
 *  кадровик передаёт в бухгалтерию за месяц начисления; отзыв — пока там не
 *  отметили «начислено». По умолчанию бухгалтерия принимает только
 *  зарегистрированный документ. Выключенные «Начисления» — блока нет. */
function PayrollBlock({
  config, doc, list, requiresRegistration, onChanged,
}: {
  config: DocConfig; doc: HrDoc; list: ListFlags; requiresRegistration: boolean;
  onChanged: (doc: HrDoc) => void;
}) {
  const { t } = useTranslation();
  const [month, setMonth] = useState(thisMonth);
  const handOver = useMutation({
    mutationFn: () => handOverHrDoc(config.key, doc.id, month),
    onSuccess: (saved) => {
      onChanged(saved);
      toast.success(t('hr.docs.payrollHanded', 'Передано в бухгалтерию: {{month}}',
        { month: saved.payroll?.month_label ?? month }));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const withdraw = useMutation({
    mutationFn: () => withdrawHrDocPayroll(config.key, doc.id),
    onSuccess: (saved) => {
      onChanged(saved);
      toast.success(t('hr.docs.payrollWithdrawn', 'Отозвано из бухгалтерии'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  if (!config.payroll || !doc.payroll_available) return null;
  const payroll = doc.payroll ?? null;
  if (!payroll && !list.can_edit) return null;
  const approved = doc.approval_state === 'approved';

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={t('hr.docs.payrollLabel', 'Бухгалтерия')}>
      <h4 className="text-sm font-semibold">{t('hr.docs.payrollLabel', 'Бухгалтерия')}</h4>
      {payroll ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium',
            payroll.status === 'accrued'
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>
            {payroll.status === 'accrued'
              ? t('hr.docs.payrollAccrued', 'Начислено')
              : t('hr.docs.payrollWaiting', 'Ждёт начисления')}
          </span>
          <span>{t('hr.docs.payrollMonth', 'месяц начисления: {{month}}', { month: payroll.month_label })}</span>
          {payroll.actual_amount != null && (
            <span className="text-muted-foreground">
              {t('hr.docs.payrollActual', 'по авансовому отчёту: {{amount}}', { amount: money(payroll.actual_amount) })}
            </span>
          )}
          {payroll.status === 'handed' && list.can_edit && (
            <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
              {t('hr.docs.payrollWithdraw', 'Отозвать')}
            </Button>
          )}
          {payroll.status === 'accrued' && (
            <p className="basis-full text-xs text-muted-foreground">
              {t('hr.docs.payrollAccruedHint', 'Бухгалтерия уже начислила — документ заперт. Если начисление ошибочно, его отменяет бухгалтер.')}
            </p>
          )}
        </div>
      ) : !approved ? (
        <p className="text-sm text-muted-foreground">
          {t('hr.docs.payrollAfterApproval', 'Передать в бухгалтерию можно после утверждения документа.')}
        </p>
      ) : requiresRegistration && !doc.registration ? (
        <p className="text-sm text-muted-foreground">
          {t('hr.docs.payrollNeedsRegistration', 'Сначала зарегистрируйте документ — бухгалтерия принимает документы с номером.')}
        </p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs text-muted-foreground">
            {t('hr.docs.payrollMonthLabel', 'Месяц начисления')}
            <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-9 w-40" />
          </label>
          <Button size="sm" disabled={!/^\d{4}-\d{2}$/.test(month) || handOver.isPending}
            onClick={() => handOver.mutate()}>
            {t('hr.docs.payrollHandOver', 'Передать в бухгалтерию')}
          </Button>
        </div>
      )}
    </section>
  );
}

interface Props {
  config: DocConfig;
  open: boolean;
  /** `null` — новый документ. */
  doc: HrDoc | null;
  list: ListFlags;
  defaults?: Record<string, string>;
  /** Бухгалтерия принимает только зарегистрированные (`hr-documents/settings`). */
  payrollRequiresRegistration?: boolean;
  onClose: () => void;
  onSaved: (doc: HrDoc) => void;
}

export function HrDocDialog({
  config, open, doc, list, defaults, payrollRequiresRegistration = true, onClose, onSaved,
}: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const initial = useMemo(() => formFromDoc(config, doc, defaults), [config, doc, defaults]);
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (open) { setForm(initial); setError(null); setConfirmDelete(false); }
  }, [open, initial]);

  const kinds = new Set(config.fields.map((f) => f.kind));
  const employees = useQuery({
    queryKey: ['hr-docs-employees'],
    queryFn: () => fetchEmployees({ limit: '200' }),
    enabled: open && (kinds.has('employee') || config.key === 'vacation-schedules'),
  });
  const positions = useQuery({ queryKey: ['hr-docs-positions'], queryFn: fetchPositions, enabled: open && kinds.has('position') });
  const departments = useQuery({ queryKey: ['hr-docs-departments'], queryFn: fetchDepartments, enabled: open && kinds.has('department') });
  const options: Record<string, Option[]> = {
    employee: (employees.data ?? [])
      .map((e) => ({ value: String(e.id), label: [e.full_name, e.position_title].filter(Boolean).join(' — ') }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ru')),
    position: (positions.data ?? []).map((p) => ({ value: String(p.id), label: p.title })),
    department: (departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
  };
  // Документ, которого ещё нет в списке, всё равно показывает своего сотрудника.
  if (doc?.employee_id && !options.employee.some((o) => o.value === String(doc.employee_id))) {
    options.employee.unshift({ value: String(doc.employee_id), label: doc.employee_name ?? `#${doc.employee_id}` });
  }

  const editable = doc ? doc.editable && list.can_edit : list.can_create;
  const refresh = (saved: HrDoc) => {
    qc.setQueryData(hrDocKey(config.key, saved.id), saved);
    qc.invalidateQueries({ queryKey: hrDocsKey(config.key) });
    if (saved.employee_id) qc.invalidateQueries({ queryKey: employeeHrDocsKey(saved.employee_id) });
  };
  const save = useMutation({
    mutationFn: () => {
      const body = bodyFromForm(config, form, { initial: doc ? initial : undefined, salary: list.edits_salary });
      return doc ? patchHrDoc(config.key, doc.id, body) : createHrDoc(config.key, body);
    },
    onSuccess: (saved) => {
      refresh(saved);
      toast.success(t('hr.docs.saved', 'Сохранено'));
      onSaved(saved);
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const remove = useMutation({
    mutationFn: () => deleteHrDoc(config.key, doc!.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: hrDocsKey(config.key) });
      if (doc?.employee_id) qc.invalidateQueries({ queryKey: employeeHrDocsKey(doc.employee_id) });
      toast.success(t('hr.docs.deleted', 'Документ удалён'));
      onClose();
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const submit = () => {
    const missing = missingRequired(config, form, list.edits_salary);
    if (missing.length > 0) {
      setError(t('hr.docs.fillRequired', 'Заполните: {{fields}}',
        { fields: missing.map((f) => t(f.label, f.fallback)).join(', ') }));
      return;
    }
    setError(null);
    save.mutate();
  };

  const visible = config.fields.filter((field) => !(field.showIf && !field.showIf(form))
    && !(field.salary && !(list.sees_salary || list.edits_salary)));

  const lockHint = doc?.registration
    ? t('hr.docs.registeredHint', 'Документ зарегистрирован ({{label}}) — правка закрыта. Чтобы изменить его, аннулируйте регистрацию.',
      { label: doc.registration.label })
    : doc && !doc.editable
      ? t('hr.docs.lockedHint', 'Документ на согласовании или уже решён — правка закрыта. Вернуть на доработку можно в карточке согласования.')
      : null;
  // До утверждения и номер, и передача в бухгалтерию ещё впереди — одна строка
  // вместо двух разделов, говорящих одно и то же.
  // Открытый график отпусков — шире: на нём диаграмма Ганта (волна 3, п.18).
  const isSchedule = Boolean(doc) && config.key === 'vacation-schedules';
  const bothWait = Boolean(doc && registrationWaits(config, doc, list) && payrollWaits(config, doc, list));

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className={cn('max-w-2xl', isSchedule && 'max-w-5xl')} {...(lockHint ? {} : { 'aria-describedby': undefined })}>
        <DialogHeader>
          <DialogTitle>{doc ? doc.title : t(config.newKey, config.newFallback)}</DialogTitle>
          {/* Подпись — только когда правка закрыта: вид документа и так
              назван заголовком и вкладкой за диалогом. */}
          {lockHint && <DialogDescription>{lockHint}</DialogDescription>}
        </DialogHeader>

        <div className="grid max-h-[62vh] gap-3 overflow-y-auto pr-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {visible.map((field) => (
              <div key={field.name} className={cn('grid gap-1.5', (field.wide || field.kind === 'textarea') && 'sm:col-span-2')}>
                <Label htmlFor={`hrdoc-${field.name}`}>
                  {t(field.label, field.fallback)}{field.required && <span className="text-destructive"> *</span>}
                </Label>
                <FieldInput
                  field={field}
                  value={form[field.name] ?? ''}
                  onChange={(value) => setForm({ ...form, [field.name]: value })}
                  disabled={!editable || (field.salary === true && !list.edits_salary)}
                  options={options}
                />
                {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
              </div>
            ))}
          </div>

          {/* Увольнение: возмещение по договорам обучения (учёт ФД, этап C) —
              подсказка; удержание кадровик передаёт в разделе «Обучение» дела. */}
          {doc && config.key === 'orders' && typeof doc.trainings_refund === 'string' && (
            <p role="note" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              {t('hr.docs.trainingsRefund',
                'По договорам обучения работник возмещает {{amount}}. Удержание передайте в бухгалтерию в разделе «Обучение» личного дела.',
                { amount: money(doc.trainings_refund) })}
            </p>
          )}

          {doc && isSchedule && (
            <ScheduleLines doc={doc} editable={editable} employees={options.employee} staff={employees.data ?? []}
              onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {bothWait && (
            <section className="border-t pt-3">
              <p className="text-sm text-muted-foreground">
                {t('hr.docs.afterApproval', 'Номер и передача в бухгалтерию — после утверждения.')}
              </p>
            </section>
          )}

          {doc && !bothWait && (
            <RegistrationBlock config={config} doc={doc} list={list}
              onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {doc && !bothWait && (
            <PayrollBlock config={config} doc={doc} list={list}
              requiresRegistration={payrollRequiresRegistration}
              onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {doc && config.approvable && doc.subject_type && doc.approval_state && (
            <section className="grid gap-2 border-t pt-3">
              <SubmitForApproval
                subjectType={doc.subject_type}
                subjectId={doc.id}
                state={doc.approval_state}
                submit={submitHrDoc(doc.subject_type)}
                invalidate={[hrDocsKey(config.key), hrDocKey(config.key, doc.id)]}
                showProcessLink
              />
              <SubjectProcesses subjectType={doc.subject_type} subjectId={doc.id} />
            </section>
          )}
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2 sm:justify-between">
          <div>
            {doc && list.can_delete && doc.editable && (
              confirmDelete ? (
                <span className="flex items-center gap-2 text-sm">
                  {t('hr.docs.deleteConfirm', 'Удалить документ?')}
                  <Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
                    {t('common.delete', 'Удалить')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>{t('common.cancel', 'Отмена')}</Button>
                </span>
              ) : (
                <Button size="sm" variant="ghost" className="gap-1.5 text-destructive" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="h-4 w-4" />{t('common.delete', 'Удалить')}
                </Button>
              )
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>{t('common.close', 'Закрыть')}</Button>
            {editable && (
              <Button onClick={submit} disabled={save.isPending}>
                {save.isPending ? t('common.saving', 'Сохранение…') : t('common.save', 'Сохранить')}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default HrDocDialog;
