/**
 * Вакансия (/hr/recruitment/vacancies/:id): шапка с действиями и воронка
 * кандидатов по этапам. Действия двигают и задачу заявки
 * (`apps/hr/recruitment/vacancies.py::set_state`): «Приостановить» — в «В
 * ожидании», «Закрыть» — в «Готово», «Отменить» — в «Отменена».
 */
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRightLeft, ExternalLink, Pencil, Plus, UserCheck } from 'lucide-react';

import {
  CANDIDATE_STAGES, fetchVacancy, recruitmentKeys, vacancyAction, type Candidate,
  type CandidateStatus, type VacancyAction,
} from '@/api/recruitment';
import HRLayout from '@/components/hr/HRLayout';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/usePermissions';
import { errorStatus, reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { CandidateDialog } from './CandidateDialog';
import {
  STAGE_TONE, VACANCY_TONE, formatDate, formatDateTime, stageLabel, vacancyStatusLabel,
} from './labels';
import { StageDialog } from './StageDialog';
import { VacancyEditDialog } from './VacancyDialogs';

const NEXT: Partial<Record<CandidateStatus, CandidateStatus>> = {
  new: 'reviewed', reviewed: 'interview', interview: 'offer', offer: 'hired',
};

function CandidateCard({ candidate, canEdit, onOpen, onStage }: {
  candidate: Candidate; canEdit: boolean; onOpen: () => void;
  onStage: (status: CandidateStatus) => void;
}) {
  const { t } = useTranslation();
  const next = NEXT[candidate.status];
  return (
    <li className="space-y-2 rounded-xl border bg-background p-3 shadow-2xs">
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <div className="font-medium leading-tight">{candidate.full_name}</div>
        <div className="text-xs text-muted-foreground">{candidate.phone || candidate.email || '—'}</div>
      </button>
      {candidate.status === 'interview' && candidate.interview_at && (
        <div className="text-xs text-amber-700 dark:text-amber-300">
          {formatDateTime(candidate.interview_at)}
        </div>
      )}
      {candidate.status === 'hired' && candidate.start_date && (
        <div className="text-xs text-emerald-700 dark:text-emerald-300">
          {t('hr.recruitment.vacancy.startsOn', 'Выход {{date}}', { date: formatDate(candidate.start_date) })}
        </div>
      )}
      {canEdit && next && (
        <Button size="sm" variant="outline" className="h-7 w-full gap-1 text-xs"
          onClick={() => onStage(next)}>
          <ArrowRightLeft className="h-3 w-3" />
          {t('hr.recruitment.vacancy.moveTo', '→ {{stage}}', { stage: stageLabel(t, next) })}
        </Button>
      )}
    </li>
  );
}

export default function VacancyPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const vacancyId = Number(id);
  const queryClient = useQueryClient();
  const permissions = usePermissions();
  const canEdit = permissions.can('hr.recruitment', 'edit');
  const canCreate = permissions.can('hr.recruitment', 'create');
  const [candidateOpen, setCandidateOpen] = useState<{ id: number | null } | null>(null);
  const [stage, setStage] = useState<{ candidate: Candidate; status: CandidateStatus } | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  const detail = useQuery({
    queryKey: recruitmentKeys.vacancy(vacancyId),
    queryFn: () => fetchVacancy(vacancyId),
    enabled: Number.isFinite(vacancyId),
  });
  const vacancy = detail.data;

  const act = useMutation({
    mutationFn: (action: VacancyAction) => vacancyAction(vacancyId, action),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['recruitment'] }),
    onError: (err) => reportApiError(err, t('hr.recruitment.vacancy.actionError', 'Не удалось выполнить действие')),
  });

  const run = (action: VacancyAction, confirm?: string) => {
    if (confirm && !window.confirm(confirm)) return;
    act.mutate(action, {
      onSuccess: () => {
        if (action === 'claim') toast.success(t('hr.recruitment.vacancy.claimed', 'Вы — рекрутер этой заявки'));
      },
    });
  };

  if (detail.isLoading) {
    return <HRLayout title={t('hr.recruitment.title', 'Рекрутинг')}><Skeleton className="h-48" /></HRLayout>;
  }
  if (!vacancy) {
    return (
      <HRLayout title={t('hr.recruitment.title', 'Рекрутинг')}>
        <p className="rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground">
          {errorStatus(detail.error) === 404
            ? t('hr.recruitment.vacancy.notFound', 'Вакансия не найдена или вне вашей области подбора.')
            : t('hr.recruitment.loadError', 'Не удалось загрузить вакансии')}
        </p>
      </HRLayout>
    );
  }

  const open = vacancy.status !== 'closed';
  const grouped = Object.fromEntries(CANDIDATE_STAGES.map((s) => [s,
    vacancy.applications.filter((a) => a.status === s)])) as Record<CandidateStatus, Candidate[]>;

  return (
    <HRLayout title={vacancy.title} subtitle={vacancy.department_name}>
      <Link to="/hr/recruitment" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />{t('hr.recruitment.vacancy.back', 'Все вакансии')}
      </Link>

      <section className="space-y-4 rounded-2xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', VACANCY_TONE[vacancy.status])}>
            {vacancyStatusLabel(t, vacancy.status, vacancy.close_reason)}
          </span>
          {vacancy.task && (
            <Link to={`/tasks/${vacancy.task.id}`}
              className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
              <ExternalLink className="h-3.5 w-3.5" />
              {t('hr.recruitment.vacancy.task', 'Задача {{key}}', { key: vacancy.task.key })}
            </Link>
          )}
          {canEdit && (
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              {open && vacancy.task && !vacancy.recruiter_id && (
                <Button size="sm" className="gap-1.5" disabled={act.isPending} onClick={() => run('claim')}>
                  <UserCheck className="h-4 w-4" />{t('hr.recruitment.vacancy.claim', 'Взять в работу')}
                </Button>
              )}
              {vacancy.status === 'open' && (
                <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run('hold')}>
                  {t('hr.recruitment.vacancy.hold', 'Приостановить')}
                </Button>
              )}
              {vacancy.status === 'on_hold' && (
                <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run('resume')}>
                  {t('hr.recruitment.vacancy.resume', 'Возобновить')}
                </Button>
              )}
              {open && (
                <>
                  <Button size="sm" variant="outline" disabled={act.isPending}
                    onClick={() => run('close', t('hr.recruitment.vacancy.closeConfirm',
                      'Закрыть подбор? Задача заявки уйдёт в «Готово».'))}>
                    {t('hr.recruitment.vacancy.close', 'Закрыть')}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-destructive" disabled={act.isPending}
                    onClick={() => run('cancel', t('hr.recruitment.vacancy.cancelConfirm',
                      'Отменить заявку? Задача уйдёт в «Отменена», назначенные собеседования отменятся.'))}>
                    {t('hr.recruitment.vacancy.cancel', 'Отменить')}
                  </Button>
                  <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => setEditOpen(true)}>
                    <Pencil className="h-4 w-4" />{t('hr.common.edit', 'Изменить')}
                  </Button>
                </>
              )}
              {!open && (
                <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run('reopen')}>
                  {t('hr.recruitment.vacancy.reopen', 'Открыть снова')}
                </Button>
              )}
            </div>
          )}
        </div>

        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.vacancy.position', 'Должность')}</dt>
            <dd>{vacancy.position_title}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.vacancy.progress', 'Принято')}</dt>
            <dd className="tabular-nums">{t('hr.recruitment.vacancy.hiredOf', '{{hired}} из {{headcount}}',
              { hired: vacancy.hired, headcount: vacancy.headcount })}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.vacancy.desiredStart', 'Выход к')}</dt>
            <dd>{formatDate(vacancy.desired_start)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.vacancy.site', 'Где работать')}</dt>
            <dd>{vacancy.site_name ?? t('hr.recruitment.request.office', 'Центральный офис')}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.vacancy.people', 'Заказчик · рекрутер')}</dt>
            <dd>{vacancy.requested_by_name ?? '—'} · {vacancy.recruiter_name
              ?? t('hr.recruitment.noRecruiter', 'рекрутер не назначен')}</dd></div>
        </dl>
        {vacancy.requirements && (
          <p className="whitespace-pre-line text-sm text-muted-foreground">{vacancy.requirements}</p>
        )}
      </section>

      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">
          {t('hr.recruitment.vacancy.pipeline', 'Кандидаты')}
          <span className="ml-2 text-sm font-normal text-muted-foreground">{vacancy.candidates}</span>
        </h2>
        {canCreate && open && (
          <Button size="sm" className="gap-1.5" onClick={() => setCandidateOpen({ id: null })}>
            <Plus className="h-4 w-4" />{t('hr.recruitment.vacancy.addCandidate', 'Кандидат')}
          </Button>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {CANDIDATE_STAGES.map((status) => (
          <section key={status} className="rounded-2xl border bg-muted/30 p-2">
            <h3 className="mb-2 flex items-center justify-between px-1 text-sm font-semibold">
              <span className={cn('rounded px-1.5 py-0.5 text-xs', STAGE_TONE[status])}>{stageLabel(t, status)}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{grouped[status].length}</span>
            </h3>
            <ul className="space-y-2">
              {grouped[status].map((candidate) => (
                <CandidateCard key={candidate.id} candidate={candidate} canEdit={canEdit && open}
                  onOpen={() => setCandidateOpen({ id: candidate.id })}
                  onStage={(next) => setStage({ candidate, status: next })} />
              ))}
              {grouped[status].length === 0 && (
                <li className="px-1 py-3 text-center text-xs text-muted-foreground">—</li>
              )}
            </ul>
          </section>
        ))}
      </div>

      <CandidateDialog open={candidateOpen != null} vacancyId={vacancy.id}
        candidateId={candidateOpen?.id ?? null} requesterId={vacancy.requested_by}
        onOpenChange={(o) => { if (!o) setCandidateOpen(null); }} />
      {stage && (
        <StageDialog candidate={stage.candidate} initialStatus={stage.status} open
          requesterId={vacancy.requested_by} onOpenChange={(o) => { if (!o) setStage(null); }} />
      )}
      {canEdit && <VacancyEditDialog vacancy={vacancy} open={editOpen} onOpenChange={setEditOpen} />}
    </HRLayout>
  );
}
