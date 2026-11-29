/**
 * Диалоги раздела «Трудовой договор»: завести или изменить договор, прекратить
 * его, добавить допсоглашение. Отправку и ошибки ведёт `ContractSection`;
 * диалог собирает значения и проверяет очевидное (срочному договору —
 * дата окончания), остальное проверит сервер (`personnel_file/contracts.py`).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  AmendmentKind, ContractAmendmentInput, ContractKind, EmploymentContract,
  EmploymentContractInput, EmploymentType, WorkMode,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

import { todayIso } from './age';

const SELECT = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

const CONTRACT_KINDS: [ContractKind, string][] = [
  ['indefinite', 'На неопределённый срок'],
  ['fixed_term', 'На определённый срок'],
  ['specific_work', 'На время выполнения определённой работы'],
  ['replacement', 'На время замещения отсутствующего работника'],
  ['seasonal', 'На время сезонной работы'],
];
const EMPLOYMENT_TYPES: [EmploymentType, string][] = [
  ['main', 'Основное место работы'],
  ['internal_part_time', 'Внутреннее совместительство'],
  ['external_part_time', 'Внешнее совместительство'],
];
const WORK_MODES: [WorkMode, string][] = [
  ['on_site', 'На рабочем месте работодателя'],
  ['remote', 'Дистанционная работа'],
  ['combined', 'Комбинированный формат'],
];
const AMENDMENT_KINDS: [AmendmentKind, string][] = [
  ['change', 'Изменение условий'],
  ['extension', 'Продление срока'],
  ['reinstatement', 'Восстановление на работе'],
];

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/* ─── Договор: завести или изменить ──────────────────────────────────── */

interface ContractFormState {
  number: string;
  signed_at: string;
  start_date: string;
  kind: ContractKind;
  end_date: string;
  probation_months: string;
  employment_type: EmploymentType;
  work_mode: WorkMode;
  esutd_registered_at: string;
}

function initialContract(contract: EmploymentContract | null, hireDate: string | null): ContractFormState {
  return {
    number: contract?.number ?? '',
    signed_at: contract?.signed_at ?? hireDate ?? '',
    start_date: contract?.start_date ?? hireDate ?? '',
    kind: contract?.kind ?? 'indefinite',
    end_date: contract?.end_date ?? '',
    probation_months: contract?.probation_months != null ? String(contract.probation_months) : '',
    employment_type: contract?.employment_type ?? 'main',
    work_mode: contract?.work_mode ?? 'on_site',
    esutd_registered_at: contract?.esutd.conclusion.registered_at ?? '',
  };
}

export function ContractDialog({
  open, contract, hireDate, busy, onClose, onSubmit,
}: {
  open: boolean;
  /** `null` — новый договор. */
  contract: EmploymentContract | null;
  hireDate: string | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: EmploymentContractInput) => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<ContractFormState>(() => initialContract(contract, hireDate));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) { setForm(initialContract(contract, hireDate)); setError(null); }
  }, [open, contract, hireDate]);

  const needsEnd = form.kind === 'fixed_term';
  const hasEnd = form.kind !== 'indefinite';
  const submit = () => {
    if (!form.signed_at || !form.start_date) {
      setError(t('hr.contracts.errDates', 'Укажите дату подписания и дату начала работы'));
      return;
    }
    if (needsEnd && !form.end_date) {
      setError(t('hr.contracts.errEnd', 'У договора на определённый срок укажите дату окончания'));
      return;
    }
    setError(null);
    onSubmit({
      number: form.number.trim(),
      signed_at: form.signed_at,
      start_date: form.start_date,
      kind: form.kind,
      end_date: hasEnd ? form.end_date || null : null,
      probation_months: form.probation_months === '' ? null : Number(form.probation_months),
      employment_type: form.employment_type,
      work_mode: form.work_mode,
      esutd_registered_at: form.esutd_registered_at || null,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {contract
              ? t('hr.contracts.editTitle', 'Трудовой договор')
              : t('hr.contracts.createTitle', 'Новый трудовой договор')}
          </DialogTitle>
          <DialogDescription>
            {t('hr.contracts.formHint', 'Скан договора загружается в разделе «Документы». Здесь — реквизиты и условия: по ним считаются сроки ЕСУТД и подбираются документы дела.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 max-h-[65vh] gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
          <Field id="ct-number" label={t('hr.contracts.number', 'Номер договора')}>
            <Input id="ct-number" value={form.number} maxLength={64}
              onChange={(e) => setForm({ ...form, number: e.target.value })} />
          </Field>
          <Field id="ct-signed" label={t('hr.contracts.signedAt', 'Дата подписания обеими сторонами')}>
            <DateInput id="ct-signed" value={form.signed_at} onChange={(v) => setForm({ ...form, signed_at: v })} />
          </Field>
          <Field id="ct-start" label={t('hr.contracts.startDate', 'Дата начала работы')}>
            <DateInput id="ct-start" value={form.start_date} onChange={(v) => setForm({ ...form, start_date: v })} />
          </Field>
          <Field id="ct-probation" label={t('hr.contracts.probation', 'Испытательный срок')}
            hint={t('hr.contracts.probationHint', 'До 3 месяцев, у руководителей до 6 (ст. 36 ТК РК)')}>
            <select id="ct-probation" className={SELECT} value={form.probation_months}
              onChange={(e) => setForm({ ...form, probation_months: e.target.value })}>
              <option value="">{t('hr.contracts.noProbation', 'Без испытательного срока')}</option>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>{t('hr.contracts.months', '{{n}} мес.', { n })}</option>
              ))}
            </select>
          </Field>
          <div className="sm:col-span-2">
            <Field id="ct-kind" label={t('hr.contracts.kind', 'Срок договора (ст. 30 ТК РК)')}>
              <select id="ct-kind" className={SELECT} value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as ContractKind })}>
                {CONTRACT_KINDS.map(([value, fallback]) => (
                  <option key={value} value={value}>{t(`hr.contracts.kinds.${value}`, fallback)}</option>
                ))}
              </select>
            </Field>
          </div>
          {hasEnd && (
            <Field id="ct-end" label={needsEnd
              ? t('hr.contracts.endDate', 'Дата окончания')
              : t('hr.contracts.endDateOptional', 'Дата окончания (если известна)')}>
              <DateInput id="ct-end" value={form.end_date} onChange={(v) => setForm({ ...form, end_date: v })} />
            </Field>
          )}
          <Field id="ct-type" label={t('hr.contracts.employmentType', 'Место работы')}
            hint={t('hr.contracts.employmentTypeHint', 'Внешнему совместителю в дело нужна справка с основного места работы')}>
            <select id="ct-type" className={SELECT} value={form.employment_type}
              onChange={(e) => setForm({ ...form, employment_type: e.target.value as EmploymentType })}>
              {EMPLOYMENT_TYPES.map(([value, fallback]) => (
                <option key={value} value={value}>{t(`hr.contracts.employmentTypes.${value}`, fallback)}</option>
              ))}
            </select>
          </Field>
          <Field id="ct-mode" label={t('hr.contracts.workMode', 'Формат работы')}>
            <select id="ct-mode" className={SELECT} value={form.work_mode}
              onChange={(e) => setForm({ ...form, work_mode: e.target.value as WorkMode })}>
              {WORK_MODES.map(([value, fallback]) => (
                <option key={value} value={value}>{t(`hr.contracts.workModes.${value}`, fallback)}</option>
              ))}
            </select>
          </Field>
          {!contract && (
            <div className="sm:col-span-2">
              <Field id="ct-esutd" label={t('hr.contracts.alreadyRegistered', 'Уже внесён в ЕСУТД')}
                hint={t('hr.contracts.alreadyRegisteredHint', 'Для давних договоров — дата внесения из ЕСУТД. Пусто — договор попадёт в «Что внести в ЕСУТД».')}>
                <DateInput id="ct-esutd" value={form.esutd_registered_at}
                  onChange={(v) => setForm({ ...form, esutd_registered_at: v })} />
              </Field>
            </div>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('common.cancel', 'Отмена')}</Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? t('common.saving', 'Сохранение…') : t('common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Прекращение договора ───────────────────────────────────────────── */

const TERMINATION_SUGGESTIONS = [
  'По соглашению сторон',
  'По инициативе работника',
  'По инициативе работодателя',
  'Истечение срока трудового договора',
];

export function TerminateDialog({
  open, defaultDate, busy, onClose, onSubmit,
}: {
  open: boolean;
  /** Дата увольнения сотрудника, если она уже есть. */
  defaultDate: string | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: EmploymentContractInput) => void;
}) {
  const { t } = useTranslation();
  const [date, setDate] = useState(defaultDate ?? todayIso());
  const [basis, setBasis] = useState('');
  useEffect(() => {
    if (open) { setDate(defaultDate ?? todayIso()); setBasis(''); }
  }, [open, defaultDate]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('hr.contracts.terminateTitle', 'Прекращение трудового договора')}</DialogTitle>
          <DialogDescription>
            {t('hr.contracts.terminateHint', 'Сведения о прекращении вносятся в ЕСУТД не позднее 3 рабочих дней со дня расторжения.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field id="ct-term-date" label={t('hr.contracts.terminatedAt', 'Дата прекращения')}>
            <DateInput id="ct-term-date" value={date} onChange={setDate} />
          </Field>
          <Field id="ct-term-basis" label={t('hr.contracts.terminationBasis', 'Основание (статья ТК РК)')}
            hint={t('hr.contracts.terminationBasisHint', 'Например: «пп. … ст. … ТК РК — по соглашению сторон». Номер статьи — по приказу о прекращении.')}>
            <Input id="ct-term-basis" list="ct-term-basis-list" value={basis} maxLength={255}
              onChange={(e) => setBasis(e.target.value)} />
            <datalist id="ct-term-basis-list">
              {TERMINATION_SUGGESTIONS.map((s) => <option key={s} value={s} />)}
            </datalist>
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('common.cancel', 'Отмена')}</Button>
          <Button disabled={busy || !date}
            onClick={() => onSubmit({ terminated_at: date, termination_basis: basis.trim() })}>
            {t('hr.contracts.terminate', 'Прекратить договор')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Допсоглашение ──────────────────────────────────────────────────── */

const blankAmendment = () => ({
  number: '', signed_at: todayIso(), kind: 'change' as AmendmentKind,
  new_end_date: '', effective_date: '', subject: '', esutd_registered_at: '',
});

export function AmendmentDialog({
  open, busy, onClose, onSubmit,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: ContractAmendmentInput) => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState(blankAmendment);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) { setForm(blankAmendment()); setError(null); }
  }, [open]);

  const submit = () => {
    if (!form.signed_at) {
      setError(t('hr.contracts.errAmendmentDate', 'Укажите дату подписания допсоглашения'));
      return;
    }
    if (form.kind === 'extension' && !form.new_end_date) {
      setError(t('hr.contracts.errNewEnd', 'Укажите новую дату окончания договора'));
      return;
    }
    setError(null);
    onSubmit({
      number: form.number.trim(),
      signed_at: form.signed_at,
      kind: form.kind,
      new_end_date: form.kind === 'extension' ? form.new_end_date : null,
      effective_date: form.effective_date || null,
      subject: form.subject.trim(),
      esutd_registered_at: form.esutd_registered_at || null,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('hr.contracts.amendmentTitle', 'Дополнительное соглашение')}</DialogTitle>
          <DialogDescription>
            {t('hr.contracts.amendmentHint', 'Изменения и продление вносятся в ЕСУТД не позднее 15 календарных дней со дня подписания, восстановление — 10 рабочих дней.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="am-number" label={t('hr.contracts.amendmentNumber', 'Номер')}>
            <Input id="am-number" value={form.number} maxLength={64}
              onChange={(e) => setForm({ ...form, number: e.target.value })} />
          </Field>
          <Field id="am-signed" label={t('hr.contracts.signedAtShort', 'Дата подписания')}>
            <DateInput id="am-signed" value={form.signed_at} onChange={(v) => setForm({ ...form, signed_at: v })} />
          </Field>
          <Field id="am-kind" label={t('hr.contracts.amendmentKind', 'Что меняется')}>
            <select id="am-kind" className={SELECT} value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as AmendmentKind })}>
              {AMENDMENT_KINDS.map(([value, fallback]) => (
                <option key={value} value={value}>{t(`hr.contracts.amendmentKinds.${value}`, fallback)}</option>
              ))}
            </select>
          </Field>
          {form.kind === 'extension' ? (
            <Field id="am-new-end" label={t('hr.contracts.newEndDate', 'Новая дата окончания')}>
              <DateInput id="am-new-end" value={form.new_end_date}
                onChange={(v) => setForm({ ...form, new_end_date: v })} />
            </Field>
          ) : (
            <Field id="am-effective" label={t('hr.contracts.effectiveDate', 'Действует с')}>
              <DateInput id="am-effective" value={form.effective_date}
                onChange={(v) => setForm({ ...form, effective_date: v })} />
            </Field>
          )}
          <div className="sm:col-span-2">
            <Field id="am-subject" label={t('hr.contracts.subject', 'Суть изменения')}>
              <Textarea id="am-subject" rows={2} value={form.subject} maxLength={2000}
                onChange={(e) => setForm({ ...form, subject: e.target.value })} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field id="am-esutd" label={t('hr.contracts.alreadyRegistered', 'Уже внесён в ЕСУТД')}>
              <DateInput id="am-esutd" value={form.esutd_registered_at}
                onChange={(v) => setForm({ ...form, esutd_registered_at: v })} />
            </Field>
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('common.cancel', 'Отмена')}</Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? t('common.saving', 'Сохранение…') : t('common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
