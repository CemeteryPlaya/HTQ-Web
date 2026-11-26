/**
 * Рекрутинг от задачи (22.11): вакансии, кандидаты, настройки.
 *
 * Вакансия рождается из задачи «Подбор сотрудника» (окно «Создать задачу»,
 * блок `extension`) — ручки создания вакансии нет. Ручки — `apps/hr/views.py`
 * («Рекрутинг от задачи»), логика — `apps/hr/recruitment`.
 */
import api from './client';

const HR = 'hr/v1/';

export type VacancyStatus = 'open' | 'on_hold' | 'closed';
export type CloseReason = '' | 'filled' | 'cancelled' | 'manual';
export type CandidateStatus = 'new' | 'reviewed' | 'interview' | 'offer' | 'rejected' | 'hired';
export type CandidateSource = '' | 'hh' | 'referral' | 'site' | 'social' | 'agency' | 'other';

export const CANDIDATE_STAGES: CandidateStatus[] = [
  'new', 'reviewed', 'interview', 'offer', 'hired', 'rejected',
];
export const CANDIDATE_SOURCES: Exclude<CandidateSource, ''>[] = [
  'hh', 'referral', 'site', 'social', 'agency', 'other',
];

export type StageCounts = Record<CandidateStatus, number>;

export interface Vacancy {
  id: number;
  title: string;
  position_id: number;
  position_title: string;
  department_id: number;
  department_name: string;
  headcount: number;
  hired: number;
  stages: StageCounts;
  candidates: number;
  status: VacancyStatus;
  status_label: string;
  close_reason: CloseReason;
  close_reason_label: string;
  desired_start: string | null;
  /** Где будет работать принятый (26.11); `null` — центральный офис. */
  site_id?: number | null;
  site_name?: string | null;
  requested_by: number | null;
  requested_by_name: string | null;
  recruiter_id: number | null;
  recruiter_name: string | null;
  task: { id: number; key: string; status: string } | null;
  opened_at: string | null;
  closed_at: string | null;
}

export interface VacancyDetail extends Vacancy {
  requirements: string;
  description: string;
  applications: Candidate[];
}

export interface Candidate {
  id: number;
  vacancy_id: number;
  vacancy_title: string;
  last_name: string;
  first_name: string;
  middle_name: string;
  full_name: string;
  phone: string;
  email: string;
  source: CandidateSource;
  source_label: string;
  status: CandidateStatus;
  status_label: string;
  notes: string;
  cover_letter: string;
  pd_consent_at: string | null;
  interview_at: string | null;
  interview_place: string;
  interviewer_id: number | null;
  interviewer_name: string | null;
  interview_task_id: number | null;
  start_date: string | null;
  onboarding_task_id: number | null;
  employee_id: number | null;
  employee_name: string | null;
  rejection_reason: string;
  applied_at: string | null;
  status_changed_at: string | null;
}

export interface CandidateEvent {
  id: number;
  kind: string;
  kind_label: string;
  from_status: string;
  to_status: string;
  to_status_label: string;
  comment: string;
  actor_id: number | null;
  actor_name: string | null;
  at: string | null;
}

export interface CandidateDetail extends Candidate {
  events: CandidateEvent[];
}

export interface Page<T> {
  items: T[];
  total: number;
  truncated: boolean;
}

export interface VacancyPage extends Page<Vacancy> {
  counts: { active: number; closed: number; all: number };
}

export interface RecruitmentSettings {
  department_id: number | null;
  department_name: string | null;
  onboarding_user_id: number | null;
  onboarding_user_name: string | null;
}

export type VacancyFilter = 'active' | 'open' | 'on_hold' | 'closed' | 'all';
export type VacancyAction = 'hold' | 'resume' | 'cancel' | 'close' | 'reopen' | 'claim';

export interface CandidateInput {
  vacancy_id: number;
  last_name: string;
  first_name: string;
  middle_name: string;
  phone: string;
  email: string;
  source: CandidateSource;
  cover_letter: string;
  notes: string;
  pd_consent: boolean;
}

export interface StageInput {
  status: CandidateStatus;
  comment?: string;
  interview_at?: string | null;
  interview_place?: string;
  interviewer_id?: number | null;
  start_date?: string | null;
  rejection_reason?: string;
}

/** Блок `extension` задачи «Подбор сотрудника». */
export interface RecruitmentRequest {
  position_id: number;
  department_id: number;
  headcount: number;
  desired_start: string | null;
  requirements: string;
  /** Объект (26.11); `null` — центральный офис. */
  site_id: number | null;
}

const clean = (params: Record<string, string | number | null | undefined>) =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));

export const recruitmentKeys = {
  all: ['recruitment'] as const,
  vacancies: (filters: object) => ['recruitment', 'vacancies', filters] as const,
  vacancy: (id: number) => ['recruitment', 'vacancy', id] as const,
  candidates: (filters: object) => ['recruitment', 'candidates', filters] as const,
  candidate: (id: number) => ['recruitment', 'candidate', id] as const,
  settings: ['recruitment', 'settings'] as const,
};

export const fetchVacancies = async (filters: { status?: VacancyFilter; q?: string }) =>
  (await api.get<VacancyPage>(`${HR}vacancies/`, { params: clean(filters) })).data;

export const fetchVacancy = async (id: number) =>
  (await api.get<VacancyDetail>(`${HR}vacancies/${id}/`)).data;

export const patchVacancy = async (id: number, body: Partial<Pick<VacancyDetail,
  'title' | 'headcount' | 'desired_start' | 'requirements' | 'description' | 'site_id'>>) =>
  (await api.patch<VacancyDetail>(`${HR}vacancies/${id}/`, body)).data;

export const vacancyAction = async (id: number, action: VacancyAction) =>
  (await api.post<VacancyDetail>(`${HR}vacancies/${id}/${action}`)).data;

export const fetchCandidates = async (filters: { vacancy_id?: number; status?: string; q?: string }) =>
  (await api.get<Page<Candidate>>(`${HR}applications/`, { params: clean(filters) })).data;

export const fetchCandidate = async (id: number) =>
  (await api.get<CandidateDetail>(`${HR}applications/${id}/`)).data;

export const createCandidate = async (body: CandidateInput) =>
  (await api.post<CandidateDetail>(`${HR}applications/`, body)).data;

export const patchCandidate = async (id: number, body: Partial<CandidateInput>) =>
  (await api.patch<CandidateDetail>(`${HR}applications/${id}/`, body)).data;

export const deleteCandidate = async (id: number) => {
  await api.delete(`${HR}applications/${id}/`);
};

export const changeStage = async (id: number, body: StageInput) =>
  (await api.post<CandidateDetail>(`${HR}applications/${id}/stage`, body)).data;

export const linkEmployee = async (id: number, employeeId: number) =>
  (await api.post<CandidateDetail>(`${HR}applications/${id}/employee`,
    { employee_id: employeeId })).data;

export const fetchRecruitmentSettings = async () =>
  (await api.get<RecruitmentSettings>(`${HR}recruitment/settings`)).data;

export const saveRecruitmentSettings = async (body: Partial<Pick<RecruitmentSettings,
  'department_id' | 'onboarding_user_id'>>) =>
  (await api.put<RecruitmentSettings>(`${HR}recruitment/settings`, body)).data;
