/**
 * Блоки окна карточки задачи от рекрутинга (22.11): заявка на подбор,
 * собеседование, выход сотрудника. Данные — поле `extension` карточки
 * (`apps/hr/recruitment/card.py`): что показать человеку, решил сервер —
 * ФИО кандидатов видят автор заявки, рекрутер и держатель права «Подбор»,
 * резюме — те, кому его открывает владелец файлов.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { CalendarClock, ExternalLink, MapPin, Phone, UserCheck, UserPlus, UserSearch } from 'lucide-react';

import {
  CANDIDATE_STAGES, linkEmployee, type CandidateStatus, type StageCounts,
} from '@/api/recruitment';
import { EmployeeFormDialog, type EmployeePrefill } from '@/components/hr/EmployeeFormDialog';
import { FilesPanel } from '@/components/files/FilesPanel';
import { Button } from '@/components/ui/button';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';
import type { TaskExtension } from '@/types/tasks';

import { cardKeys } from '@/features/tasks/board/card/api';
import {
  STAGE_TONE, candidateStatusLabel, formatDate, formatDateTime, stageLabel,
  vacancyStatusLabel, VACANCY_TONE,
} from '../labels';

interface RecruitmentData {
  vacancy_id: number;
  title: string;
  position_title: string;
  department_name: string;
  headcount: number;
  hired: number;
  stages: StageCounts;
  desired_start: string | null;
  /** Где будет работать принятый (26.11); `null` — центральный офис. */
  site_name?: string | null;
  status: 'open' | 'on_hold' | 'closed';
  close_reason: string;
  requirements: string;
  requested_by_name: string | null;
  recruiter_name: string | null;
  shortlist: { id: number; name: string; status: CandidateStatus; interview_at: string | null;
    start_date: string | null }[];
  can_open: boolean;
}

interface InterviewData {
  application_id: number;
  candidate: string;
  phone: string;
  vacancy_title: string;
  interview_at: string | null;
  interview_place: string;
  interviewer_name: string | null;
  status: CandidateStatus;
  resume_owner: { type: string; id: number } | null;
  can_open: boolean;
}

interface OnboardingData {
  application_id: number;
  candidate: string;
  start_date: string | null;
  vacancy_title: string;
  position_title: string;
  department_name: string;
  employee: { id: number; name: string } | null;
  /** Карточка есть, а учётной записи нет — подсказка (вариант А, 26.11). */
  employee_has_account?: boolean | null;
  can_create_employee: boolean;
  prefill: EmployeePrefill | null;
  can_open: boolean;
}

function Frame({ icon, title, children, aside }: {
  icon: React.ReactNode; title: string; children: React.ReactNode; aside?: React.ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-3" data-testid="extension-block">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">{icon}{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="truncate text-sm">{children}</div>
    </div>
  );
}

export function RecruitmentCardBlock({ data }: { data: RecruitmentData }) {
  const { t } = useTranslation();
  const percent = Math.min(100, Math.round((data.hired / Math.max(1, data.headcount)) * 100));
  return (
    <Frame
      icon={<UserSearch className="h-4 w-4 text-sky-600" />}
      title={t('hr.recruitment.card.request', 'Подбор сотрудника')}
      aside={(
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', VACANCY_TONE[data.status])}>
          {vacancyStatusLabel(t, data.status, data.close_reason)}
        </span>
      )}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Fact label={t('hr.recruitment.card.position', 'Должность')}>{data.position_title}</Fact>
        <Fact label={t('hr.recruitment.card.department', 'Отдел')}>{data.department_name}</Fact>
        <Fact label={t('hr.recruitment.card.desiredStart', 'Выход к')}>{formatDate(data.desired_start)}</Fact>
        {data.site_name && (
          <Fact label={t('hr.recruitment.card.site', 'Объект')}>{data.site_name}</Fact>
        )}
        <Fact label={t('hr.recruitment.card.recruiter', 'Рекрутер')}>
          {data.recruiter_name ?? t('hr.recruitment.card.noRecruiter', 'ещё не назначен')}
        </Fact>
      </div>
      <div>
        <div className="mb-1 flex justify-between text-xs text-muted-foreground">
          <span>{t('hr.recruitment.card.hired', 'Принято {{hired}} из {{headcount}}',
            { hired: data.hired, headcount: data.headcount })}</span>
          <span>{percent}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar"
          aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full rounded-full bg-emerald-500" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {CANDIDATE_STAGES.map((stage) => (
          <span key={stage} className={cn('rounded-md px-2 py-0.5 text-xs', STAGE_TONE[stage])}>
            {stageLabel(t, stage)}: {data.stages?.[stage] ?? 0}
          </span>
        ))}
      </div>
      {data.shortlist.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {data.shortlist.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 truncate font-medium">{row.name}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className={cn('rounded px-1.5 py-0.5', STAGE_TONE[row.status])}>
                  {candidateStatusLabel(t, row.status)}
                </span>
                {row.status === 'interview' && formatDateTime(row.interview_at)}
                {row.status === 'hired' && row.start_date && t('hr.recruitment.card.startsOn',
                  'выход {{date}}', { date: formatDate(row.start_date) })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.requirements && (
        <p className="whitespace-pre-line text-sm text-muted-foreground">{data.requirements}</p>
      )}
      {data.can_open && (
        <Button asChild variant="outline" size="sm" className="gap-1.5">
          <Link to={`/hr/recruitment/vacancies/${data.vacancy_id}`}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t('hr.recruitment.card.openInRecruitment', 'Открыть в «Рекрутинге»')}
          </Link>
        </Button>
      )}
    </Frame>
  );
}

export function InterviewCardBlock({ data }: { data: InterviewData }) {
  const { t } = useTranslation();
  return (
    <Frame icon={<CalendarClock className="h-4 w-4 text-amber-600" />}
      title={t('hr.recruitment.card.candidate', 'Кандидат')}>
      <div className="space-y-1">
        <div className="text-base font-semibold">{data.candidate}</div>
        <div className="text-sm text-muted-foreground">{data.vacancy_title}</div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Fact label={t('hr.recruitment.card.when', 'Когда')}>{formatDateTime(data.interview_at)}</Fact>
        <Fact label={t('hr.recruitment.card.interviewer', 'Проводит')}>{data.interviewer_name ?? '—'}</Fact>
        {data.interview_place && (
          <Fact label={t('hr.recruitment.card.place', 'Где')}>
            <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{data.interview_place}</span>
          </Fact>
        )}
        {data.phone && (
          <Fact label={t('hr.recruitment.card.phone', 'Телефон')}>
            <a className="inline-flex items-center gap-1 text-primary hover:underline" href={`tel:${data.phone}`}>
              <Phone className="h-3.5 w-3.5" />{data.phone}
            </a>
          </Fact>
        )}
      </div>
      {data.resume_owner && (
        <FilesPanel ownerType={data.resume_owner.type} ownerId={data.resume_owner.id}
          title={t('hr.recruitment.card.resume', 'Резюме')} readOnly />
      )}
      {data.can_open && (
        <Button asChild variant="outline" size="sm" className="gap-1.5">
          <Link to={`/hr/recruitment?candidate=${data.application_id}`}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t('hr.recruitment.card.openCandidate', 'Анкета в «Рекрутинге»')}
          </Link>
        </Button>
      )}
    </Frame>
  );
}

export function OnboardingCardBlock({ data, taskId }: { data: OnboardingData; taskId: number }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);

  const linkCreated = async (employee: { id: number }) => {
    try {
      await linkEmployee(data.application_id, employee.id);
      toast.success(t('hr.recruitment.card.employeeLinked', 'Карточка сотрудника заведена и связана с кандидатом'));
    } catch (err) {
      reportApiError(err, t('hr.recruitment.card.linkError', 'Карточка заведена, но связать её с кандидатом не удалось'));
    }
    queryClient.invalidateQueries({ queryKey: cardKeys.card(taskId) });
    queryClient.invalidateQueries({ queryKey: ['recruitment'] });
  };

  return (
    <Frame icon={<UserCheck className="h-4 w-4 text-emerald-600" />}
      title={t('hr.recruitment.card.onboarding', 'Выход сотрудника')}>
      <div className="space-y-1">
        <div className="text-base font-semibold">{data.candidate}</div>
        <div className="text-sm text-muted-foreground">
          {data.position_title} · {data.department_name}
        </div>
      </div>
      <Fact label={t('hr.recruitment.card.startDate', 'Дата выхода')}>{formatDate(data.start_date)}</Fact>
      {data.employee ? (
        <>
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link to={`/hr/employees/${data.employee.id}`}>
              <ExternalLink className="h-3.5 w-3.5" />
              {t('hr.recruitment.card.employeeCard', 'Карточка сотрудника: {{name}}', { name: data.employee.name })}
            </Link>
          </Button>
          {data.employee_has_account === false && (
            <p role="note" className="text-xs text-amber-700 dark:text-amber-300">
              {t('hr.recruitment.card.noAccount',
                'У карточки нет учётной записи — сотрудник не сможет войти. Привяжите её в карточке: «Подтянуть данные».')}
            </p>
          )}
        </>
      ) : data.can_create_employee && (
        <>
          <Button size="sm" className="gap-1.5" onClick={() => setFormOpen(true)}>
            <UserPlus className="h-3.5 w-3.5" />
            {t('hr.recruitment.card.createEmployee', 'Создать карточку сотрудника')}
          </Button>
          <EmployeeFormDialog open={formOpen} employee={null} onOpenChange={setFormOpen}
            prefill={data.prefill} onCreated={linkCreated} />
        </>
      )}
    </Frame>
  );
}

/** Блок карточки по типу хозяина; незнакомый тип — без блока. */
export function RecruitmentExtension({ extension, taskId }: { extension: TaskExtension; taskId: number }) {
  if (extension.type === 'recruitment') {
    return <RecruitmentCardBlock data={extension as unknown as RecruitmentData} />;
  }
  if (extension.type === 'interview') {
    return <InterviewCardBlock data={extension as unknown as InterviewData} />;
  }
  if (extension.type === 'onboarding') {
    return <OnboardingCardBlock data={extension as unknown as OnboardingData} taskId={taskId} />;
  }
  return null;
}
