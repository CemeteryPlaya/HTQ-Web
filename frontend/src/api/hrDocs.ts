/**
 * Кадровые документы (личное дело, этап 4): приказы, премии, поощрения,
 * взыскания, заявления на отпуск, командировки, график отпусков —
 * `/api/hr/v1/<тип>` (`backend/apps/hr/services/hr_documents_service.py`).
 *
 * Ответ строки один для всех типов: общие поля (`id`, `title`, `date`,
 * `approval_state`, `editable`, сотрудник) и поля типа. Отправка на
 * согласование — общая кадровая ручка `approvals/<тип>/<id>/submit`.
 *
 * Учёт (запрос финансового директора): отбор реестра на сервере, итоги по
 * всему отбору, выгрузка xlsx, регистрационный номер «12-к» в журнале типа
 * (`backend/apps/hr/services/registration_service.py`) и сами журналы;
 * передача премий и командировок в бухгалтерию («Начисления», `api/payroll.ts`).
 */
import type { AxiosResponse } from 'axios';

import api from '@/api/client';
import { API_ENDPOINTS } from '@/api/endpoints';
import { saveBlob } from '@/lib/download';
import type { ApprovalProcess, ApprovalState } from '@/types/signoff';

const HR = `${API_ENDPOINTS.hr}/`;

export const HR_DOC_KEYS = [
  'orders', 'bonuses', 'awards', 'reprimands', 'leave-requests', 'business-trips', 'vacation-schedules',
] as const;
export type HrDocKey = typeof HR_DOC_KEYS[number];

export const isHrDocKey = (value: string | undefined): value is HrDocKey =>
  (HR_DOC_KEYS as readonly string[]).includes(value ?? '');

export interface ScheduleLine {
  id: number;
  employee_id: number;
  employee_name: string;
  position_title: string | null;
  /** Отдел сотрудника (волна 3): диаграмма группирует по нему, а не по имени —
   *  одноимённые отделы разных веток. Сервер отдаёт всегда; `null` — защита. */
  department_id: number | null;
  department_name: string | null;
  date_from: string;
  date_to: string;
  days: number;
}

export type RegistrationJournal = 'personnel' | 'leave' | 'trip' | 'incentive' | 'discipline';

/** Регистрационный номер документа в журнале — «12-к». */
export interface HrDocRegistration {
  id: number;
  journal: RegistrationJournal;
  journal_title: string;
  number: string;
  reg_date: string;
  /** «№ 12-к от 20.11.2026» — так номер пишется в истории и Т-2. */
  label: string;
  manual: boolean;
}

/** Позиция «Начислений» документа (`apps.payroll`): передано за месяц или
 *  уже начислено бухгалтером. */
export interface HrDocPayroll {
  item_id: number;
  status: 'handed' | 'accrued';
  /** Первое число месяца начисления. */
  month: string;
  month_label: string;
  amount: string | null;
  accrued_at: string | null;
  actual_amount: string | null;
}

/** Строка реестра: общие поля плюс поля своего типа (остальные ключи). */
export interface HrDoc {
  id: number;
  doc: HrDocKey;
  url: string;
  title: string;
  date: string | null;
  subject_type: string | null;
  approval_state: ApprovalState | null;
  /** Правится: черновик или «на доработке» и не зарегистрирован. */
  editable: boolean;
  created_at: string | null;
  registration: HrDocRegistration | null;
  journal: RegistrationJournal;
  employee_id: number | null;
  employee_name: string | null;
  personnel_number: string | null;
  position_title: string | null;
  department_name: string | null;
  lines?: ScheduleLine[];
  /** Только у премий и командировок: позиция в бухгалтерии или `null`. */
  payroll?: HrDocPayroll | null;
  /** «Начисления» включены у компании — иначе статус не показывается. */
  payroll_available?: boolean;
  [field: string]: unknown;
}

/** Счётчики вкладок состояния — по отбору без самого состояния. */
export interface HrDocCounts {
  all: number;
  draft: number;
  pending: number;
  approved: number;
  rejected: number;
}

/** Итоги по всему отбору (не по показанным строкам): число, суммы типа
 *  (`amount`, `estimated_cost`, `salary` — `null` без права на оклады),
 *  дни отпусков и командировок. */
export interface HrDocTotals {
  count: number;
  days?: number;
  [sum: string]: string | number | null | undefined;
}

export interface HrDocList {
  items: HrDoc[];
  /** Всего в отборе; строк в ответе — не больше 500 (`truncated`). */
  total: number;
  truncated: boolean;
  counts: HrDocCounts | null;
  totals: HrDocTotals;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
  /** Зарегистрировать утверждённый документ. */
  can_register: boolean;
  /** Номер вручную, задним числом, аннулирование — руководитель кадровой службы. */
  can_register_manual: boolean;
  sees_salary: boolean;
  edits_salary: boolean;
  /** Тип передаётся в бухгалтерию, и «Начисления» включены. */
  payroll_available?: boolean;
}

/** Отбор реестра — те же параметры у выгрузки. */
export interface HrDocFilters {
  state?: 'draft' | 'pending' | 'approved' | 'rejected';
  date_from?: string;
  date_to?: string;
  kind?: string;
  registered?: 'yes' | 'no';
  department_id?: number;
  employee_id?: number;
  q?: string;
  /** Бухгалтерия: не передан, ждёт начисления, начислено. */
  payroll?: 'none' | 'handed' | 'accrued';
}

export type HrDocBody = Record<string, string | number | null>;

/** Префикс всех запросов типа: сброс по нему перечитывает и списки, и карточки. */
export const hrDocsKey = (doc: HrDocKey) => ['hr-docs', doc] as const;
export const hrDocsListKey = (doc: HrDocKey, filters: HrDocFilters) =>
  ['hr-docs', doc, 'list', filters] as const;
export const hrDocKey = (doc: HrDocKey, id: number) => ['hr-docs', doc, id] as const;
export const employeeHrDocsKey = (employeeId: number) => ['hr-employee-docs', employeeId] as const;

/** Параметры запроса без пустых значений. */
function filterParams(filters: HrDocFilters): Record<string, string | number> {
  return Object.fromEntries(Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')) as Record<string, string | number>;
}

export const fetchHrDocs = async (doc: HrDocKey, filters: HrDocFilters = {}): Promise<HrDocList> =>
  (await api.get<HrDocList>(`${HR}${doc}`, { params: filterParams(filters) })).data;

/** Реестр типа в xlsx по тому же отбору — со строкой итогов. */
export async function downloadHrDocs(doc: HrDocKey, filters: HrDocFilters, fileName: string): Promise<void> {
  const res = await api.get(`${HR}${doc}/export.xlsx`, { params: filterParams(filters), responseType: 'blob' });
  saveBlob(res.data as Blob, fileName);
}

export const registerHrDoc = async (
  doc: HrDocKey, id: number, body: { reg_date?: string; seq?: number } = {},
): Promise<HrDoc> => (await api.post<HrDoc>(`${HR}${doc}/${id}/register`, body)).data;

export const annulHrDocRegistration = async (doc: HrDocKey, id: number, reason: string): Promise<HrDoc> =>
  (await api.post<HrDoc>(`${HR}${doc}/${id}/register/annul`, { reason })).data;

/** Передать утверждённый документ в бухгалтерию за месяц `ГГГГ-ММ`. */
export const handOverHrDoc = async (doc: HrDocKey, id: number, month: string): Promise<HrDoc> =>
  (await api.post<HrDoc>(`${HR}${doc}/${id}/payroll`, { month })).data;

/** Отозвать из бухгалтерии — пока там не отметили «начислено». */
export const withdrawHrDocPayroll = async (doc: HrDocKey, id: number): Promise<HrDoc> =>
  (await api.delete<HrDoc>(`${HR}${doc}/${id}/payroll`)).data;

/* ── журналы регистрации ───────────────────────────────────────────────── */

export interface JournalSetting {
  code: RegistrationJournal;
  index: string;
  title: string;
  default_index: string;
  default_title: string;
  /** Срок хранения журнала — подпись выгрузки. */
  storage: string;
  node: 'hr.orders' | 'hr.incentives' | 'hr.absences';
  /** Видит ли вызывающий документы этого журнала. */
  visible: boolean;
}

export interface HrDocsSettings {
  journals: JournalSetting[];
  /** Индексы меняет руководитель кадровой службы на всю компанию. */
  can_edit: boolean;
  /** Журналы ведут на всю компанию — у области отдела их нет. */
  can_view_journals: boolean;
  /** Бухгалтерия принимает только зарегистрированные документы. */
  payroll_requires_registration?: boolean;
}

export interface JournalRow {
  id: number;
  seq: number;
  number: string;
  reg_date: string;
  doc: HrDocKey;
  object_id: number;
  url: string | null;
  title: string;
  employee_id: number | null;
  employee_name: string;
  personnel_number: string | null;
  manual: boolean;
  annulled_at: string | null;
  annul_reason: string;
}

export interface RegistrationJournalData extends Omit<JournalSetting, 'visible'> {
  year: number;
  /** Номера до него выданы на бумаге — не пропуски. */
  base: number;
  last: number;
  rows: JournalRow[];
  gaps: number[];
  gaps_count: number;
}

export const HR_DOCS_SETTINGS_KEY = ['hr-docs-settings'] as const;
export const registrationJournalKey = (journal: RegistrationJournal, year: number) =>
  ['hr-registration-journal', journal, year] as const;

export const fetchHrDocsSettings = async (): Promise<HrDocsSettings> =>
  (await api.get<HrDocsSettings>(`${HR}hr-documents/settings`)).data;

export const putHrDocsSettings = async (
  journals: Partial<Record<RegistrationJournal, { index?: string; title?: string; start?: { year: number; number: number } }>>,
): Promise<HrDocsSettings> =>
  (await api.put<HrDocsSettings>(`${HR}hr-documents/settings`, { journals })).data;

export const fetchRegistrationJournal = async (
  journal: RegistrationJournal, year: number,
): Promise<RegistrationJournalData> =>
  (await api.get<RegistrationJournalData>(`${HR}registration-journal`, { params: { journal, year } })).data;

export async function downloadRegistrationJournal(
  journal: RegistrationJournal, year: number, fileName: string,
): Promise<void> {
  const res = await api.get(`${HR}registration-journal.xlsx`, { params: { journal, year }, responseType: 'blob' });
  saveBlob(res.data as Blob, fileName);
}

export const fetchHrDoc = async (doc: HrDocKey, id: number): Promise<HrDoc> =>
  (await api.get<HrDoc>(`${HR}${doc}/${id}`)).data;

export const createHrDoc = async (doc: HrDocKey, body: HrDocBody): Promise<HrDoc> =>
  (await api.post<HrDoc>(`${HR}${doc}`, body)).data;

export const patchHrDoc = async (doc: HrDocKey, id: number, body: HrDocBody): Promise<HrDoc> =>
  (await api.patch<HrDoc>(`${HR}${doc}/${id}`, body)).data;

export const deleteHrDoc = async (doc: HrDocKey, id: number): Promise<void> => {
  await api.delete(`${HR}${doc}/${id}`);
};

/** Отправка на согласование — для `SubmitForApproval.submit`. */
export const submitHrDoc = (subjectType: string) =>
  (id: number): Promise<AxiosResponse<ApprovalProcess>> =>
    api.post<ApprovalProcess>(`${HR}approvals/${subjectType}/${id}/submit`);

const linesUrl = (scheduleId: number) => `${HR}vacation-schedules/${scheduleId}/lines`;

export const addScheduleLine = async (scheduleId: number, body: HrDocBody): Promise<HrDoc> =>
  (await api.post<HrDoc>(linesUrl(scheduleId), body)).data;

export const deleteScheduleLine = async (scheduleId: number, lineId: number): Promise<HrDoc> =>
  (await api.delete<HrDoc>(`${linesUrl(scheduleId)}/${lineId}`)).data;

/** Документы одного сотрудника по видимым вызывающему типам — раздел дела. */
export const fetchEmployeeHrDocs = async (
  employeeId: number,
): Promise<{ documents: Partial<Record<HrDocKey, HrDoc[]>> }> =>
  (await api.get(`${HR}employees/${employeeId}/hr-documents`)).data;
