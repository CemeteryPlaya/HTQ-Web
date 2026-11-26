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
 * Карточка сотрудника (`ApplyBlock`, 24.11): утверждённый приказ о переводе
 * или увольнении кадровик переносит в карточку кнопкой — с предпросмотром.
 * Печать (24.11): PDF печатной формы в новой вкладке. Ознакомление
 * (`AckBlock`, 24.11): кто из работников изданного документа ознакомлен, отметки
 * кадровика и «Напомнить».
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { BellRing, CheckCircle2, Printer, Trash2, UserCog } from 'lucide-react';

import { fetchDepartments, fetchEmployee, fetchEmployees, fetchPositions, fetchWorkSites } from '@/api/hr';
import {
  addScheduleLine, annulHrDocRegistration, applyOrder, createHrDoc, deleteHrDoc, deleteScheduleLine,
  employeeHrDocsKey, fetchHrDocAcks, fetchOrderApply, handOverHrDoc, hrDocAcksKey, hrDocKey, hrDocsKey,
  linkHireOrder, markHrDocAck, openHrDocPdf, orderApplyKey, patchHrDoc, registerHrDoc, remindHrDocAck, removeHrDocAck,
  submitHrDoc, withdrawHrDocPayroll,
  absenceActingKey, createActingAssignment, fetchAbsenceActing,
  type AckHrMethod, type AckMark, type HrDoc, type HrDocAcks, type HrDocList,
} from '@/api/hrDocs';
import { contractsKey, personnelFileKey } from '@/api/personnelFile';
import { FilesPanel } from '@/components/files/FilesPanel';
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

import {
  bodyFromForm, formFromDoc, missingRequired, money, type DocConfig, type FieldDef,
} from './docConfig';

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
    case 'site':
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

/** Строки графика отпусков: кто, с какого по какое, сколько дней. */
function ScheduleLines({
  doc, editable, employees, onChanged,
}: { doc: HrDoc; editable: boolean; employees: Option[]; onChanged: (doc: HrDoc) => void }) {
  const { t } = useTranslation();
  const [line, setLine] = useState({ employee_id: '', date_from: '', date_to: '' });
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

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={t('hr.docs.scheduleLines', 'Строки графика')}>
      <h4 className="text-sm font-semibold">{t('hr.docs.scheduleLines', 'Строки графика')}</h4>
      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('hr.docs.noLines', 'Строк пока нет — добавьте отпуска сотрудников.')}</p>
      ) : (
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
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem_auto] sm:items-end">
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
          <Button type="button" size="sm" disabled={add.isPending || !line.employee_id || !line.date_from || !line.date_to}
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

/** «Применить к карточке» (24.11): утверждённый приказ о переводе или
 *  увольнении кадровик переносит в карточку сотрудника. До этого карточку
 *  правили руками, и после приказа об увольнении она оставалась «Работает», а
 *  договор — не прекращённым. Сначала — что изменится (тексты от сервера),
 *  потом кнопка; перенос один раз. Кнопку видит тот, кто ведёт приказы и
 *  вправе переводить и увольнять (`can_apply` от сервера). */
function ApplyBlock({ doc, onChanged }: { doc: HrDoc; onChanged: (doc: HrDoc) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const appliedAt = typeof doc.applied_at === 'string' ? doc.applied_at : null;
  const employeeId = doc.employee_id;
  const preview = useQuery({
    queryKey: orderApplyKey(doc.id),
    queryFn: () => fetchOrderApply(doc.id),
    enabled: appliedAt === null,
  });
  const apply = useMutation({
    mutationFn: () => applyOrder(doc.id),
    onSuccess: (saved) => {
      onChanged(saved);
      qc.invalidateQueries({ queryKey: orderApplyKey(doc.id) });
      // Карточка, реестр, договоры (а с ними ЕСУТД) и личное дело сотрудника.
      qc.invalidateQueries({ queryKey: ['hr-employees'] });
      qc.invalidateQueries({ queryKey: ['hr-quick-stats'] });
      if (employeeId != null) {
        qc.invalidateQueries({ queryKey: ['hr-employee-card', employeeId] });
        qc.invalidateQueries({ queryKey: contractsKey(employeeId) });
        qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
      }
      toast.success(t('hr.docs.apply.done', 'Приказ перенесён в карточку сотрудника'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const title = t('hr.docs.apply.title', 'Карточка сотрудника');
  const cardLink = employeeId != null && (
    <Link to={`/hr/employees/${employeeId}`} className="text-sm text-primary hover:underline">
      {t('hr.docs.apply.openCard', 'Открыть карточку')}
    </Link>
  );

  if (appliedAt) {
    return (
      <section className="grid gap-2 border-t pt-3" aria-label={title}>
        <h4 className="text-sm font-semibold">{title}</h4>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden />
          {t('hr.docs.apply.applied', 'Перенесено в карточку {{date}}', {
            date: new Date(appliedAt).toLocaleDateString('ru-RU'),
          })}
          {cardLink}
        </p>
      </section>
    );
  }

  const data = preview.data;
  if (!data?.applicable) return null;

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={title}>
      <h4 className="text-sm font-semibold">{title}</h4>
      {(data.changes.length > 0 || data.contracts.length > 0) && (
        <ul className="grid gap-1 text-sm">
          {data.changes.map((change) => (
            <li key={change.field}>
              <span className="text-muted-foreground">{change.label}:</span>{' '}
              {change.from} → <span className="font-medium">{change.to}</span>
            </li>
          ))}
          {data.contracts.map((contract) => (
            <li key={contract.id}>
              {t('hr.docs.apply.contract', '{{label}} — прекращается {{date}}', {
                label: contract.label, date: fromIsoDate(contract.terminated_at),
              })}
            </li>
          ))}
        </ul>
      )}
      {/* Перевод меняет условия договора — допсоглашение и срок ЕСУТД (25.11). */}
      {data.amendment && (
        <p className="rounded-xl border bg-muted/40 px-3 py-2 text-sm">
          {t('hr.docs.apply.amendment', 'К договору «{{contract}}» добавится допсоглашение от {{date}}: {{subject}} Срок внесения в ЕСУТД — 15 календарных дней.', {
            contract: data.amendment.contract_label,
            date: fromIsoDate(data.amendment.signed_at),
            subject: data.amendment.subject,
          })}
        </p>
      )}
      {data.basis && data.contracts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('hr.docs.apply.basis', 'Основание прекращения: {{basis}}', { basis: data.basis })}
        </p>
      )}
      {/* Права и вход уволенного закрываются сами со следующего дня (25.11). */}
      {data.access_closes_on && (
        <p className="rounded-xl border bg-muted/40 px-3 py-2 text-sm">
          {t('hr.docs.apply.accessCloses', 'С {{date}} права должности и вход в компанию у сотрудника закроются сами: день увольнения — последний рабочий. Учётная запись и переписка сохраняются.', {
            date: fromIsoDate(data.access_closes_on),
          })}
        </p>
      )}
      {/* Что передать до увольнения (26.11): роли в кадрах и дела у соседей. */}
      {data.handover && data.handover.length > 0 && (
        <div role="note" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <p className="font-medium">{t('hr.docs.apply.handover', 'Что передать до увольнения')}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {data.handover.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      )}
      {data.warnings.map((warning) => (
        <p key={warning} role="note"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {warning}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        {data.can_apply ? (
          <Button size="sm" className="gap-2" disabled={apply.isPending} onClick={() => apply.mutate()}>
            <UserCog className="h-4 w-4" />
            {t('hr.docs.apply.button', 'Применить к карточке')}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('hr.docs.apply.noRight', 'Применить может тот, кто ведёт приказы и вправе переводить и увольнять сотрудников.')}
          </p>
        )}
        {cardLink}
      </div>
    </section>
  );
}

/** Приказ о приёме кандидата без карточки (25.11): после того как карточку
 *  завели, приказ связывают с ней — иначе он не попадёт в кадровую историю,
 *  личное дело и ознакомление (исправить утверждённый приказ уже нельзя). */
function HireLinkBlock({ doc, employees, canEdit, onChanged }: {
  doc: HrDoc; employees: Option[]; canEdit: boolean; onChanged: (doc: HrDoc) => void;
}) {
  const { t } = useTranslation();
  const [employeeId, setEmployeeId] = useState('');
  const link = useMutation({
    mutationFn: () => linkHireOrder(doc.id, Number(employeeId)),
    onSuccess: (saved) => {
      onChanged(saved);
      toast.success(t('hr.docs.hireLink.done', 'Приказ связан с карточкой сотрудника'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const title = t('hr.docs.apply.title', 'Карточка сотрудника');
  return (
    <section className="grid gap-2 border-t pt-3" aria-label={title}>
      <h4 className="text-sm font-semibold">{title}</h4>
      <p className="text-sm text-muted-foreground">
        {t('hr.docs.hireLink.hint', 'Приказ о приёме «{{name}}» не связан с карточкой: без связи его нет в кадровой истории, в личном деле и в ознакомлении. Когда карточку завели — выберите её.', {
          name: typeof doc.candidate_name === 'string' ? doc.candidate_name : '',
        })}
      </p>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <select className={cn(SELECT, 'h-9 w-auto min-w-[16rem]')} value={employeeId}
            aria-label={t('hr.docs.fields.employee', 'Сотрудник')}
            onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">{t('hr.docs.choose', '— выберите —')}</option>
            {employees.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <Button size="sm" disabled={!employeeId || link.isPending} onClick={() => link.mutate()}>
            {t('hr.docs.hireLink.button', 'Связать с карточкой')}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Текущий месяц `ГГГГ-ММ` — месяц начисления по умолчанию. */
const thisMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

/** Сегодня `ГГГГ-ММ-ДД` по часам браузера — дата отметки по умолчанию. */
const todayIso = () => {
  const now = new Date();
  return `${thisMonth()}-${String(now.getDate()).padStart(2, '0')}`;
};

const ACK_HR_METHODS: [AckHrMethod, string][] = [
  ['paper', 'Подпись на бумаге'],
  ['refused', 'Отказ от подписи'],
  ['mailed', 'Копия заказным письмом'],
];

const ACK_TONE: Record<AckMark['method'], string> = {
  electronic: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  paper: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  refused: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  mailed: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
};

function AckBadge({ mark }: { mark: AckMark }) {
  const { t } = useTranslation();
  return (
    <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', ACK_TONE[mark.method])}
      title={[mark.note, mark.recorded_by_name].filter(Boolean).join(' · ') || undefined}>
      {t(`hr.docs.ack.methods.${mark.method}`, mark.label)} · {fromIsoDate(mark.on)}
    </span>
  );
}

/** Ознакомление (24.11): кто из работников изданного документа ознакомлен —
 *  сам в профиле («в системе») или под роспись (отметка кадровика: подпись на
 *  бумаге, отказ от подписи, копия заказным письмом). Срок «под роспись» —
 *  только у взыскания (ТК РК ст. 65 п. 5), его считает сервер. */
/** Временный исполнитель должности на время отпуска или командировки
 *  (26.11): кто уже назначен, какие дни не закрыты, и назначение — с
 *  должностью, датами отсутствия и основанием из документа. Назначает
 *  держатель `hr:admin` существующей ручкой `acting-assignments`. */
function ActingBlock({ config, doc, employees }: { config: DocConfig; doc: HrDoc; employees: Option[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = absenceActingKey(config.key, doc.id);
  const query = useQuery({ queryKey: key, queryFn: () => fetchAbsenceActing(config.key, doc.id) });
  const [form, setForm] = useState<{ employee_id: string; date_from: string; date_to: string; basis: string } | null>(null);
  const data = query.data;
  const assign = useMutation({
    mutationFn: () => createActingAssignment({
      position_id: data!.position!.id, employee_id: Number(form!.employee_id),
      date_from: form!.date_from, date_to: form!.date_to, basis: form!.basis.trim(),
    }),
    onSuccess: () => {
      toast.success(t('hr.docs.acting.assigned', 'Временный исполнитель назначен'));
      setForm(null);
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  if (!data?.available || !data.position || !data.period) return null;

  const title = t('hr.docs.acting.title', 'Временный исполнитель');
  const period = (row: { date_from: string; date_to: string }) =>
    `${fromIsoDate(row.date_from)}–${fromIsoDate(row.date_to)}`;
  const candidates = employees.filter((o) => o.value !== String(data.employee_id ?? doc.employee_id));
  const firstGap = data.gaps[0];

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={title}>
      <h4 className="text-sm font-semibold">{title}</h4>
      <p className="text-sm">
        {t('hr.docs.acting.position', 'Должность «{{position}}» на {{period}}.', {
          position: data.position.title, period: period(data.period),
        })}
        {data.routes.length > 0 && ` ${t('hr.docs.acting.routes', 'Через неё идут согласования: {{routes}}.', {
          routes: data.routes.map((r) => r.subject_label).filter((v, i, a) => a.indexOf(v) === i).join(', '),
        })}`}
      </p>
      {data.acting.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {data.acting.map((row) => (
            <li key={row.id} className="px-3 py-1.5">
              <span className="font-medium">{row.employee_name}</span>
              <span className="text-muted-foreground"> · {period(row)} · {row.basis}</span>
            </li>
          ))}
        </ul>
      )}
      {data.needed && data.gaps.length > 0 && (
        <p role="note" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {t('hr.docs.acting.gaps', 'Не закрыто: {{gaps}}. Документы, которые придут на эту должность, будут ждать возвращения сотрудника.', {
            gaps: data.gaps.map(period).join(', '),
          })}
        </p>
      )}
      {!data.needed && data.acting.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('hr.docs.acting.notNeeded', 'Должность не руководящая и в маршрутах согласования не участвует — временный исполнитель обычно не нужен.')}
        </p>
      )}
      {data.can_assign && firstGap && (form ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem] sm:items-end">
          <select className={SELECT} value={form.employee_id}
            aria-label={t('hr.docs.acting.employee', 'Кто исполняет')}
            onChange={(e) => setForm({ ...form, employee_id: e.target.value })}>
            <option value="">{t('hr.docs.choose', '— выберите —')}</option>
            {candidates.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <DateInput value={form.date_from} onChange={(v) => setForm({ ...form, date_from: v })}
            aria-label={t('hr.docs.fields.dateFrom', 'С')} />
          <DateInput value={form.date_to} onChange={(v) => setForm({ ...form, date_to: v })}
            aria-label={t('hr.docs.fields.dateTo', 'По (включительно)')} />
          <Input className="sm:col-span-3" value={form.basis}
            aria-label={t('hr.docs.acting.basis', 'Основание')}
            onChange={(e) => setForm({ ...form, basis: e.target.value })} />
          <div className="flex gap-2 sm:col-span-3">
            <Button type="button" size="sm" disabled={assign.isPending || !form.employee_id
              || !form.date_from || !form.date_to || !form.basis.trim()} onClick={() => assign.mutate()}>
              {t('hr.docs.acting.save', 'Назначить')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setForm(null)}>
              {t('common.cancel', 'Отмена')}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" size="sm" variant={data.needed ? 'default' : 'outline'} className="w-fit gap-2"
          onClick={() => setForm({ employee_id: '', date_from: firstGap.date_from, date_to: firstGap.date_to, basis: data.basis })}>
          <UserCog className="h-4 w-4" />
          {t('hr.docs.acting.assign', 'Назначить временного исполнителя')}
        </Button>
      ))}
    </section>
  );
}

function AckBlock({ config, doc }: { config: DocConfig; doc: HrDoc }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = hrDocAcksKey(config.key, doc.id);
  const acks = useQuery({ queryKey: key, queryFn: () => fetchHrDocAcks(config.key, doc.id) });
  const [marking, setMarking] = useState<number | null>(null);
  const [method, setMethod] = useState<AckHrMethod>('paper');
  const [on, setOn] = useState(todayIso);
  const [note, setNote] = useState('');

  const changed = (data: HrDocAcks) => {
    qc.setQueryData(key, data);
    // Счётчик «ознакомлены N из M» в строке реестра.
    qc.invalidateQueries({ queryKey: [...hrDocsKey(config.key), 'list'] });
  };
  const mark = useMutation({
    mutationFn: (employeeId: number) => markHrDocAck(config.key, doc.id, {
      employee_id: employeeId, method, on, note: note.trim(),
    }),
    onSuccess: (data) => {
      changed(data);
      setMarking(null);
      setNote('');
      toast.success(t('hr.docs.ack.marked', 'Отметка сохранена'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const unmark = useMutation({
    mutationFn: (employeeId: number) => removeHrDocAck(config.key, doc.id, employeeId),
    onSuccess: changed,
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const remind = useMutation({
    mutationFn: () => remindHrDocAck(config.key, doc.id),
    onSuccess: (data) => {
      changed(data);
      toast.success(t('hr.docs.ack.reminded', 'Напоминание отправлено: {{count}}', { count: data.reminded ?? 0 }));
      if (data.without_account) {
        toast.info(t('hr.docs.ack.withoutAccount',
          'Без учётной записи: {{count}} — с ними знакомят на бумаге.', { count: data.without_account }));
      }
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const data = acks.data;
  if (!data || data.reason === 'not_issued') return null;
  const title = t('hr.docs.ack.title', 'Ознакомление');
  const remindable = data.can_mark && data.persons.some((p) => !p.acknowledged && p.has_account);

  return (
    <section className="grid gap-2 border-t pt-3" aria-label={title}>
      <h4 className="flex items-center gap-2 text-sm font-semibold">
        {title}
        {data.total > 0 && (
          <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium',
            data.done === data.total
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'bg-muted text-muted-foreground')}>
            {t('hr.docs.ack.counter', '{{done}} из {{total}}', { done: data.done, total: data.total })}
          </span>
        )}
      </h4>
      {data.deadline && (
        <p className="text-xs text-muted-foreground">
          {t('hr.docs.ack.deadline', 'Под роспись — до {{date}}', { date: fromIsoDate(data.deadline) })}
          {data.deadline_rule && <> · {data.deadline_rule}</>}
        </p>
      )}
      {data.needs_registration && (
        <p className="text-xs text-muted-foreground">
          {t('hr.docs.ack.needsRegistration',
            'Под роспись — в течение трёх рабочих дней со дня издания (ТК РК ст. 65 п. 5). Зарегистрируйте приказ — срок посчитается от даты регистрации.')}
        </p>
      )}
      {!data.available ? (
        <p className="text-sm text-muted-foreground">
          {data.reason === 'no_lines'
            ? t('hr.docs.ack.noLines', 'В графике нет строк — знакомить некого.')
            : t('hr.docs.ack.noEmployee',
              'У приказа нет карточки сотрудника — отметить ознакомление некому. Лист ознакомления есть в печатной форме.')}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border text-sm">
          {data.persons.map((person) => (
            <li key={person.employee_id} className="grid gap-2 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{person.name}</span>
                {person.electronic && <AckBadge mark={person.electronic} />}
                {person.hr_mark && <AckBadge mark={person.hr_mark} />}
                {!person.acknowledged && (
                  <span className="text-xs text-muted-foreground">
                    {t('hr.docs.ack.notYet', 'не ознакомлен(а)')}
                  </span>
                )}
                {person.overdue && (
                  <span className="rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                    {t('hr.docs.ack.overdue', 'срок под роспись прошёл')}
                  </span>
                )}
                {data.can_mark && marking !== person.employee_id && (
                  <span className="ml-auto flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7"
                      onClick={() => { setMarking(person.employee_id); setOn(todayIso()); }}>
                      {person.hr_mark ? t('hr.docs.ack.change', 'Изменить') : t('hr.docs.ack.mark', 'Отметить')}
                    </Button>
                    {person.hr_mark && (
                      <Button size="sm" variant="ghost" className="h-7 text-destructive"
                        disabled={unmark.isPending} onClick={() => unmark.mutate(person.employee_id)}>
                        {t('hr.docs.ack.unmark', 'Снять')}
                      </Button>
                    )}
                  </span>
                )}
              </div>
              {marking === person.employee_id && (
                <div className="flex flex-wrap items-end gap-2">
                  <select className={cn(SELECT, 'h-9 w-auto')} value={method}
                    aria-label={t('hr.docs.ack.method', 'Как ознакомлен')}
                    onChange={(e) => setMethod(e.target.value as AckHrMethod)}>
                    {ACK_HR_METHODS.map(([code, fallback]) => (
                      <option key={code} value={code}>{t(`hr.docs.ack.methods.${code}`, fallback)}</option>
                    ))}
                  </select>
                  <div className="w-36">
                    <DateInput value={on} onChange={setOn} aria-label={t('hr.docs.ack.on', 'Дата')} />
                  </div>
                  <Input value={note} onChange={(e) => setNote(e.target.value)} className="h-9 min-w-40 flex-1"
                    placeholder={method === 'refused'
                      ? t('hr.docs.ack.notePlaceholderRefused', 'Акт об отказе: номер, свидетели')
                      : t('hr.docs.ack.notePlaceholder', 'Примечание (необязательно)')}
                    aria-label={t('hr.docs.ack.note', 'Примечание')} />
                  <Button size="sm" disabled={!on || mark.isPending} onClick={() => mark.mutate(person.employee_id)}>
                    {t('common.save', 'Сохранить')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setMarking(null)}>{t('common.cancel', 'Отмена')}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.available && (
        <div className="flex flex-wrap items-center gap-3">
          {remindable && (
            <Button size="sm" variant="outline" className="gap-2" disabled={remind.isPending}
              onClick={() => remind.mutate()}>
              <BellRing className="h-4 w-4" />
              {t('hr.docs.ack.remind', 'Напомнить неознакомленным')}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            {t('hr.docs.ack.hint', 'Работник отмечается сам в профиле. Подпись на бумаге, отказ и письмо отмечает кадровик.')}
          </p>
        </div>
      )}
    </section>
  );
}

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
  // Объекты (24.11) — тот же справочник и кэш, что у формы сотрудника.
  const workSites = useQuery({ queryKey: ['hr-work-sites'], queryFn: fetchWorkSites, enabled: open && kinds.has('site') });
  const options: Record<string, Option[]> = {
    employee: (employees.data ?? [])
      .map((e) => ({ value: String(e.id), label: [e.full_name, e.position_title].filter(Boolean).join(' — ') }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ru')),
    position: (positions.data ?? []).map((p) => ({ value: String(p.id), label: p.title })),
    department: (departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
    // Закрытые объекты не предлагаются, но уже стоящий в приказе виден.
    site: (workSites.data?.items ?? [])
      .filter((s) => s.status !== 'closed' || String(s.id) === String(doc?.site_id ?? ''))
      .map((s) => ({ value: String(s.id), label: s.region ? `${s.name} (${s.region})` : s.name })),
  };
  // Документ, которого ещё нет в списке, всё равно показывает своего сотрудника.
  if (doc?.employee_id && !options.employee.some((o) => o.value === String(doc.employee_id))) {
    options.employee.unshift({ value: String(doc.employee_id), label: doc.employee_name ?? `#${doc.employee_id}` });
  }
  // Новый документ с сотрудником из адреса («Уволить» в реестре, ссылка из
  // личного дела): список выше — первые 200 по фамилии, и человека дальше по
  // алфавиту в нём нет. Без этого поле «Сотрудник» осталось бы пустым.
  const presetEmployeeId = !doc && initial.employee_id ? Number(initial.employee_id) : null;
  const presetMissing = presetEmployeeId != null && employees.isSuccess
    && !options.employee.some((o) => o.value === String(presetEmployeeId));
  const presetEmployee = useQuery({
    queryKey: ['hr-docs-employee', presetEmployeeId],
    queryFn: () => fetchEmployee(presetEmployeeId as number),
    enabled: open && presetMissing,
  });
  if (presetMissing && presetEmployee.data) {
    const e = presetEmployee.data;
    options.employee.unshift({ value: String(e.id), label: [e.full_name, e.position_title].filter(Boolean).join(' — ') });
  }
  // Новый приказ о приёме с сотрудником из адреса (из подбора, 25.11):
  // должность, отдел и объект берутся из его карточки, если адрес их не задал.
  const hirePrefill = presetEmployeeId != null && config.key === 'orders'
    && initial.kind === 'hire' && !initial.position_id;
  const hireEmployee = useQuery({
    queryKey: ['hr-docs-employee', presetEmployeeId],
    queryFn: () => fetchEmployee(presetEmployeeId as number),
    enabled: open && hirePrefill,
  });
  useEffect(() => {
    const e = hireEmployee.data;
    if (!hirePrefill || !e) return;
    setForm((prev) => ({
      ...prev,
      position_id: prev.position_id || (e.position_id != null ? String(e.position_id) : ''),
      department_id: prev.department_id || (e.department_id != null ? String(e.department_id) : ''),
      site_id: prev.site_id || (e.site_id != null ? String(e.site_id) : ''),
    }));
  }, [hireEmployee.data, hirePrefill]);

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

  // Печатная форма (24.11): PDF с номером, «ПРИКАЗЫВАЮ», подписью и листом
  // ознакомления; неутверждённый — с пометкой «Проект».
  const [printing, setPrinting] = useState(false);
  const print = async (current: HrDoc) => {
    setPrinting(true);
    try {
      await openHrDocPdf(config.key, current.id);
    } catch (err) {
      reportApiError(err, t('hr.docs.printFailed', 'Не удалось сформировать печатную форму'));
    } finally {
      setPrinting(false);
    }
  };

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
    && !(field.salary && !(list.sees_salary || list.edits_salary))
    // Модуль «Задачи» у компании выключен — объектов нет, поля тоже.
    && !(field.kind === 'site' && workSites.data?.available === false));

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{doc ? doc.title : t(config.newKey, config.newFallback)}</DialogTitle>
          <DialogDescription>
            {doc?.registration
              ? t('hr.docs.registeredHint', 'Документ зарегистрирован ({{label}}) — правка закрыта. Чтобы изменить его, аннулируйте регистрацию.',
                { label: doc.registration.label })
              : doc && !doc.editable
                ? t('hr.docs.lockedHint', 'Документ на согласовании или уже решён — правка закрыта. Вернуть на доработку можно в карточке согласования.')
                : t(config.tabKey, config.tabFallback)}
          </DialogDescription>
        </DialogHeader>

        <div className="grid max-h-[62vh] gap-3 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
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

          {doc && config.key === 'vacation-schedules' && (
            <ScheduleLines doc={doc} editable={editable} employees={options.employee}
              onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {doc && (
            <RegistrationBlock config={config} doc={doc} list={list}
              onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {doc && config.key === 'orders' && (doc.kind === 'dismiss' || doc.kind === 'transfer')
            && doc.employee_id != null && doc.approval_state === 'approved' && (
            <ApplyBlock doc={doc} onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {doc && config.key === 'orders' && doc.kind === 'hire' && doc.employee_id == null
            && doc.approval_state === 'approved' && (
            <HireLinkBlock doc={doc} employees={options.employee} canEdit={list.can_edit}
              onChanged={(updated) => { refresh(updated); onSaved(updated); }} />
          )}

          {/* Отсутствие держателя должности (26.11): кто её исполняет. */}
          {doc && (config.key === 'leave-requests' || config.key === 'business-trips')
            && (doc.approval_state === 'pending' || doc.approval_state === 'approved') && (
            <ActingBlock config={config} doc={doc} employees={options.employee} />
          )}

          {/* Ознакомление — у изданного документа (поощрение не согласуется). */}
          {doc && (!config.approvable || doc.approval_state === 'approved') && (
            <AckBlock config={config} doc={doc} />
          )}

          {/* Файлы документа (24.11): подписанный экземпляр и приложения —
              заявление работника, служебная записка, авансовый отчёт.
              Прикладывать можно и после утверждения; права решает сервер. */}
          {doc && typeof doc.files_owner === 'string' && (
            <section className="grid gap-2 border-t pt-3">
              <FilesPanel ownerType={doc.files_owner} ownerId={doc.id}
                title={t('hr.docs.files', 'Файлы документа')} readOnly={!list.can_edit} />
            </section>
          )}

          {doc && (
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
            {doc && (
              <Button variant="outline" className="gap-1.5" disabled={printing}
                onClick={() => void print(doc)}>
                <Printer className="h-4 w-4" />{t('hr.docs.print', 'Печать')}
              </Button>
            )}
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
