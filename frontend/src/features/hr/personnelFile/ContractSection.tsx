/**
 * Раздел «Трудовой договор» вкладки «Личное дело» (`?section=contract`).
 *
 * Договоры сотрудника (обычно один действующий; бывает прежний прекращённый
 * или внутреннее совместительство), их допсоглашения и сроки внесения в ЕСУТД:
 * заключение — 5 рабочих дней со дня подписания, изменения и продление — 15
 * календарных, прекращение — 3 рабочих дня (`backend/apps/hr/personnel_file/
 * esutd.py`). Каждое действие отвечает всем списком договоров — раздел
 * перерисовывается целиком, а дело, реестр личных дел и реестр ЕСУТД
 * перечитываются (условия договора меняют и подбор документов).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { FilePlus2, FileSignature, Pencil, Plus, Trash2, XCircle } from 'lucide-react';

import {
  ESUTD_KEY, PERSONNEL_FILES_KEY, contractsKey, createAmendment, createContract,
  deleteAmendment, deleteContract, fetchContracts, patchAmendment, patchContract,
  personnelFileKey,
  type ContractAmendment, type EmployeeContracts, type EmploymentContract, type PersonnelFile,
} from '@/api/personnelFile';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import { Skeleton } from '@/components/ui/skeleton';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { AmendmentDialog, ContractDialog, TerminateDialog } from './ContractForms';
import { EsutdMark, EsutdStatus } from './esutdUi';

type DialogState =
  | { type: 'contract'; contract: EmploymentContract | null }
  | { type: 'terminate'; contract: EmploymentContract }
  | { type: 'amendment'; contract: EmploymentContract }
  | null;

type DeleteTarget = { contract: EmploymentContract; amendment?: ContractAmendment } | null;

const STATE_TONE: Record<EmploymentContract['state'], string> = {
  active: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  upcoming: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  expired: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  terminated: 'bg-muted text-muted-foreground',
};

function documentTitle(t: ReturnType<typeof useTranslation>['t'], number: string, date: string, kind: 'contract' | 'amendment') {
  const no = number ? ` № ${number}` : '';
  return kind === 'contract'
    ? t('hr.contracts.titleOf', 'Трудовой договор{{no}} от {{date}}', { no, date: fromIsoDate(date) })
    : t('hr.contracts.amendmentOf', 'Допсоглашение{{no}} от {{date}}', { no, date: fromIsoDate(date) });
}

function StateBadge({ contract }: { contract: EmploymentContract }) {
  const { t } = useTranslation();
  const end = fromIsoDate(contract.effective_end_date);
  const text = {
    active: contract.terminated_at
      ? t('hr.contracts.state.terminating', 'Действует · прекращается {{date}}', { date: fromIsoDate(contract.terminated_at) })
      : t('hr.contracts.state.active', 'Действует'),
    upcoming: t('hr.contracts.state.upcoming', 'Начнёт действовать {{date}}', { date: fromIsoDate(contract.start_date) }),
    expired: t('hr.contracts.state.expired', 'Срок истёк {{date}} — оформите продление или прекращение', { date: end }),
    terminated: t('hr.contracts.state.terminated', 'Прекращён {{date}}', { date: fromIsoDate(contract.terminated_at) }),
  }[contract.state];
  return <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATE_TONE[contract.state])}>{text}</span>;
}

function ContractCard({
  contract, canEdit, busy, onMark, onEdit, onTerminate, onAmend, onDelete, onMarkAmendment, onDeleteAmendment,
}: {
  contract: EmploymentContract;
  canEdit: boolean;
  busy: boolean;
  onMark: (field: 'esutd_registered_at' | 'esutd_termination_registered_at', date: string) => void;
  onEdit: () => void;
  onTerminate: () => void;
  onAmend: () => void;
  onDelete: () => void;
  onMarkAmendment: (amendment: ContractAmendment, date: string) => void;
  onDeleteAmendment: (amendment: ContractAmendment) => void;
}) {
  const { t } = useTranslation();
  const extended = contract.effective_end_date && contract.effective_end_date !== contract.end_date;
  const term = contract.esutd.termination;

  return (
    <article className="overflow-hidden rounded-2xl border bg-card">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/30 px-4 py-3">
        <div className="min-w-0">
          <h4 className="flex items-center gap-2 text-sm font-semibold">
            <FileSignature className="h-4 w-4 text-primary" aria-hidden />
            {documentTitle(t, contract.number, contract.signed_at, 'contract')}
          </h4>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[contract.kind_label, contract.employment_type_label, contract.work_mode_label].join(' · ')}
          </p>
        </div>
        <StateBadge contract={contract} />
      </header>

      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">{t('hr.contracts.startDate', 'Дата начала работы')}</dt>
          <dd>{fromIsoDate(contract.start_date)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('hr.contracts.term', 'Срок')}</dt>
          <dd>
            {contract.effective_end_date
              ? t('hr.contracts.until', 'по {{date}}', { date: fromIsoDate(contract.effective_end_date) })
              : t('hr.contracts.noEnd', 'бессрочно')}
            {extended && <span className="text-xs text-muted-foreground"> {t('hr.contracts.extended', '(продлён)')}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('hr.contracts.probation', 'Испытательный срок')}</dt>
          <dd>{contract.probation_months
            ? t('hr.contracts.months', '{{n}} мес.', { n: contract.probation_months })
            : t('hr.contracts.none', 'нет')}</dd>
        </div>
        {contract.terminated_at && (
          <div>
            <dt className="text-xs text-muted-foreground">{t('hr.contracts.terminatedAt', 'Дата прекращения')}</dt>
            <dd>{fromIsoDate(contract.terminated_at)}
              {contract.termination_basis && <span className="block text-xs text-muted-foreground">{contract.termination_basis}</span>}
            </dd>
          </div>
        )}
      </dl>

      <section className="border-t px-4 py-3" aria-label={t('hr.esutd.section', 'Сведения в ЕСУТД')}>
        <h5 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t('hr.esutd.section', 'Сведения в ЕСУТД')}
        </h5>
        <ul className="grid gap-2 text-sm">
          <li className="flex flex-wrap items-center justify-between gap-2">
            <span className="grid">
              <span>{t('hr.esutd.conclusion', 'Заключение договора')}</span>
              <EsutdStatus state={contract.esutd.conclusion} />
            </span>
            {canEdit && contract.esutd.conclusion.status !== 'registered' && (
              <EsutdMark busy={busy} onSave={(date) => onMark('esutd_registered_at', date)} />
            )}
          </li>
          {contract.amendments.map((amendment) => (
            <li key={amendment.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="grid min-w-0">
                <span>
                  {documentTitle(t, amendment.number, amendment.signed_at, 'amendment')}
                  <span className="text-muted-foreground"> — {amendment.kind_label}
                    {amendment.new_end_date && ` ${t('hr.contracts.until', 'по {{date}}', { date: fromIsoDate(amendment.new_end_date) })}`}
                  </span>
                </span>
                {amendment.subject && <span className="text-xs text-muted-foreground">{amendment.subject}</span>}
                <EsutdStatus state={amendment.esutd} />
              </span>
              {canEdit && (
                <span className="flex items-center gap-1">
                  {amendment.esutd.status !== 'registered' && (
                    <EsutdMark busy={busy} onSave={(date) => onMarkAmendment(amendment, date)} />
                  )}
                  {amendment.can_delete && (
                    <Button type="button" size="icon" variant="ghost" className="h-7 w-7"
                      aria-label={t('hr.contracts.deleteAmendment', 'Удалить допсоглашение')}
                      onClick={() => onDeleteAmendment(amendment)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </span>
              )}
            </li>
          ))}
          {term && (
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span className="grid">
                <span>{t('hr.esutd.termination', 'Прекращение договора')}</span>
                {contract.termination_from_dismissal && (
                  <span className="text-xs text-amber-700 dark:text-amber-400">
                    {t('hr.contracts.dismissedNotTerminated', 'Сотрудник уволен {{date}}, а договор не прекращён: отметка о внесении закроет договор этой датой.', { date: fromIsoDate(term.event_date) })}
                  </span>
                )}
                <EsutdStatus state={term} />
              </span>
              {canEdit && term.status !== 'registered' && (
                <EsutdMark busy={busy} onSave={(date) => onMark('esutd_termination_registered_at', date)} />
              )}
            </li>
          )}
        </ul>
      </section>

      {canEdit && (
        <footer className="flex flex-wrap gap-1 border-t px-3 py-2">
          <Button type="button" size="sm" variant="ghost" className="gap-1.5" onClick={onEdit}>
            <Pencil className="h-3.5 w-3.5" />{t('hr.contracts.edit', 'Изменить')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="gap-1.5" onClick={onAmend}>
            <FilePlus2 className="h-3.5 w-3.5" />{t('hr.contracts.addAmendment', 'Допсоглашение')}
          </Button>
          {contract.state !== 'terminated' && !contract.terminated_at && (
            <Button type="button" size="sm" variant="ghost" className="gap-1.5" onClick={onTerminate}>
              <XCircle className="h-3.5 w-3.5" />{t('hr.contracts.terminate', 'Прекратить договор')}
            </Button>
          )}
          {contract.can_delete && (
            <Button type="button" size="sm" variant="ghost" className="ml-auto gap-1.5 text-destructive" onClick={onDelete}>
              <Trash2 className="h-3.5 w-3.5" />{t('common.delete', 'Удалить')}
            </Button>
          )}
        </footer>
      )}
    </article>
  );
}

export function ContractSection({ data, employeeId }: { data: PersonnelFile; employeeId: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: contractsKey(employeeId), queryFn: () => fetchContracts(employeeId) });
  const [dialog, setDialog] = useState<DialogState>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);

  const mutation = useMutation({
    mutationFn: (run: () => Promise<EmployeeContracts>) => run(),
    onSuccess: (result) => {
      qc.setQueryData(contractsKey(employeeId), result);
      // Условия договора меняют подбор документов дела, отметки — реестр ЕСУТД.
      qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
      qc.invalidateQueries({ queryKey: PERSONNEL_FILES_KEY });
      qc.invalidateQueries({ queryKey: ESUTD_KEY });
      setDialog(null);
      toast.success(t('hr.contracts.saved', 'Изменения сохранены'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const run = (fn: () => Promise<EmployeeContracts>) => mutation.mutate(fn);

  if (query.isLoading) return <Skeleton className="h-40 rounded-2xl" />;
  if (query.isError || !query.data) {
    return (
      <p className="rounded-2xl border bg-card p-6 text-center text-sm text-destructive">
        {t('hr.contracts.loadError', 'Не удалось загрузить трудовые договоры')}
      </p>
    );
  }
  const contracts = query.data.contracts;
  const canEdit = data.can_edit;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-prose text-xs text-muted-foreground">
          {t('hr.contracts.rulesHint', 'Сроки внесения в ЕСУТД (приказ МТСЗН РК № 353): заключение — 5 рабочих дней со дня подписания, изменения и продление — 15 календарных дней, прекращение — 3 рабочих дня. Рабочие дни — по производственному календарю РК.')}
        </p>
        {canEdit && (
          <Button type="button" size="sm" className="gap-1.5" onClick={() => setDialog({ type: 'contract', contract: null })}>
            <Plus className="h-4 w-4" />{t('hr.contracts.add', 'Завести договор')}
          </Button>
        )}
      </div>

      {contracts.length === 0 ? (
        <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {t('hr.contracts.empty', 'Трудовой договор ещё не заведён. Заведите его — система посчитает срок внесения в ЕСУТД.')}
        </div>
      ) : contracts.map((contract) => (
        <ContractCard
          key={contract.id}
          contract={contract}
          canEdit={canEdit}
          busy={mutation.isPending}
          onMark={(field, date) => run(() => patchContract(employeeId, contract.id, { [field]: date }))}
          onEdit={() => setDialog({ type: 'contract', contract })}
          onTerminate={() => setDialog({ type: 'terminate', contract })}
          onAmend={() => setDialog({ type: 'amendment', contract })}
          onDelete={() => setDeleteTarget({ contract })}
          onMarkAmendment={(amendment, date) => run(() => patchAmendment(
            employeeId, contract.id, amendment.id, { esutd_registered_at: date }))}
          onDeleteAmendment={(amendment) => setDeleteTarget({ contract, amendment })}
        />
      ))}

      <ContractDialog
        open={dialog?.type === 'contract'}
        contract={dialog?.type === 'contract' ? dialog.contract : null}
        hireDate={data.hire_date}
        busy={mutation.isPending}
        onClose={() => setDialog(null)}
        onSubmit={(body) => {
          const editing = dialog?.type === 'contract' ? dialog.contract : null;
          run(() => (editing
            ? patchContract(employeeId, editing.id, body)
            : createContract(employeeId, body)));
        }}
      />
      <TerminateDialog
        open={dialog?.type === 'terminate'}
        defaultDate={data.termination_date}
        busy={mutation.isPending}
        onClose={() => setDialog(null)}
        onSubmit={(body) => {
          if (dialog?.type === 'terminate') run(() => patchContract(employeeId, dialog.contract.id, body));
        }}
      />
      <AmendmentDialog
        open={dialog?.type === 'amendment'}
        busy={mutation.isPending}
        onClose={() => setDialog(null)}
        onSubmit={(body) => {
          if (dialog?.type === 'amendment') run(() => createAmendment(employeeId, dialog.contract.id, body));
        }}
      />

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogTitle>
            {deleteTarget?.amendment
              ? t('hr.contracts.deleteAmendmentTitle', 'Удалить допсоглашение?')
              : t('hr.contracts.deleteTitle', 'Удалить трудовой договор?')}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t('hr.contracts.deleteHint', 'Удалить можно только то, что ещё не внесено в ЕСУТД — например, заведённое по ошибке.')}
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogCancel>{t('common.cancel', 'Отмена')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const target = deleteTarget;
                if (!target) return;
                run(() => (target.amendment
                  ? deleteAmendment(employeeId, target.contract.id, target.amendment.id)
                  : deleteContract(employeeId, target.contract.id)));
                setDeleteTarget(null);
              }}
            >
              {t('common.delete', 'Удалить')}
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {query.data.personnel_number == null && canEdit && (
        <p className="text-xs text-muted-foreground">
          <Badge variant="outline" className="mr-1.5 font-normal">{t('hr.contracts.noPersonnelNumber', 'Табельный номер не задан')}</Badge>
          {t('hr.contracts.personnelNumberHint', 'Его задают в форме сотрудника («Редактировать»).')}
        </p>
      )}
    </div>
  );
}

export default ContractSection;
