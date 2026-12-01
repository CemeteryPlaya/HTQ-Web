/* ------------------------------------------------------------------ */
/*  HR module — shared types                                           */
/* ------------------------------------------------------------------ */

export interface Department {
  id: number;
  name: string;
  description: string;
  created_at: string;
  path?: string;
  is_active?: boolean;
}

export interface Position {
  id: number;
  title: string;
  department: number | null;
  department_id?: number | null;
  department_name: string | null;
  weight?: number;
  level?: number;
  grade?: number;
  is_active?: boolean;
  is_system?: boolean;
  /** Руководящая ли должность — включает участие во внешней иерархии. */
  is_manager?: boolean;
  /** Действует только у руководящей: командует ли нижестоящими компаниями. */
  external_hierarchy?: 'inherit' | 'none';
  /**
   * Обслуживает ли должность дочерние компании: не про подчинение, а про то,
   * с чьими данными работает должность — роли распространяются на поддерево.
   */
  serves_subsidiaries?: boolean;
  // hr_level снят с записи (задача 10 блока I.2) и нигде в этом типе больше
  // не читается — уровень живёт только в ролях apps.access.
  permissions?: {
    permissions?: string[];
  } | null;
}

/** Диапазон весов -> уровень иерархии должностей (hr/v1/positions/levels). */
export interface LevelThreshold {
  id: number;
  level_number: number;
  weight_from: number;
  weight_to: number;
  label: string | null;
  color: string | null;
}

/** Ответ hr/v1/positions/levels/{n}/next-weight — подсказка для селекта уровня. */
export interface NextWeightForLevel {
  level_number: number;
  weight: number;
  weight_from: number;
  weight_to: number;
}

export type EmployeeStatus =
  | 'active'
  | 'inactive'
  | 'terminated'
  | 'suspended'
  | 'pending'
  | 'rejected'
  | 'on_leave'
  | 'dismissed';

export interface Employee {
  id: number;
  user: number | null;
  user_id?: number | null;
  first_name?: string;
  last_name?: string;
  middle_name?: string | null;
  full_name: string;
  username?: string;
  email: string;
  position: number | null;
  position_id?: number | null;
  position_title: string | null;
  department: number | null;
  department_id?: number | null;
  department_name: string | null;
  phone: string;
  /** Табельный номер (личное дело, этап 3); NULL — не задан. */
  personnel_number?: string | null;
  date_hired: string | null;
  hire_date?: string | null;
  date_dismissed: string | null;
  termination_date?: string | null;
  status: EmployeeStatus;
  notes: string;
  bio?: string | null;
  salary?: string | number | null;
  bonus?: string | number | null;
  passport_data?: string | null;
  bank_account?: string | null;
  avatar_url?: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmployeeStats {
  total: number;
  active: number;
  on_leave: number;
  dismissed: number;
}

export interface HRUserOption {
  id: number;
  full_name: string;
  email: string;
  username?: string;
  first_name?: string;
  last_name?: string;
  patronymic?: string;
  /** Данные для переноса в карточку — их отдаёт GET /employees/users/.
   *  bio и avatar_url сюда не входят: список бывает на сотни строк, и за
   *  ними ходят точечно (`HRUserPrefill`). */
  phone?: string;
  /** Карточка сотрудника у этой учётки уже есть; null — ещё нет. */
  employee_id?: number | null;
}


/**
 * Ответ точечной ручки `employees/users/<id>/prefill/`.
 *
 * Отличие от `HRUserOption` — не в наборе полей (список теперь несёт те же
 * `bio`/`avatar_url`), а в их обязательности: у одного выбранного
 * пользователя они приходят всегда, пусть и пустыми строками.
 */
export interface HRUserPrefill extends HRUserOption {
  bio: string;
  avatar_url: string;
}

/* ---------- Префилл: перенос уже имеющихся данных в карточку ---------- */

/** Откуда берём данные. Совпадает с SOURCE_* бэкенда. */
export type PrefillSourceType = 'user' | 'employee' | 'mailbox';

export interface PrefillSourceRef {
  type: PrefillSourceType;
  id: number;
}

/**
 * Состояние одного поля в предпросмотре:
 * - `fill`     — у сотрудника пусто, можно просто заполнить (отмечено по умолчанию);
 * - `conflict` — значения расходятся, решает человек (по умолчанию снято);
 * - `same`     — совпадает, переносить нечего.
 */
export type PrefillFieldState = 'fill' | 'conflict' | 'same';

export interface PrefillFieldDiff {
  field: string;
  current: string | number | null;
  incoming: string | number | null;
  /** Человекочитаемые значения: id отделов/должностей уже развёрнуты в названия. */
  current_display: string;
  incoming_display: string;
  state: PrefillFieldState;
}

export interface PrefillPreview {
  source: { type: PrefillSourceType; id: number; title: string; subtitle: string };
  values: Record<string, string | number>;
  fields: PrefillFieldDiff[];
  fillable: number;
  conflicts: number;
}

/** Ящик как источник (GET /employees/sources/mailboxes). */
export interface MailboxSource {
  id: number;
  address: string;
  local_part: string;
  domain: string;
  display_name: string;
  user_id: number | null;
  status: string;
}

export interface UserMatch extends HRUserOption {
  match_on: string[];
  match_kind: 'exact' | 'similar';
}

export interface EmployeeMatch {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
  user_id: number | null;
  department_name: string;
  position_title: string;
  status: string;
  match_on: string[];
  match_kind: 'exact' | 'similar';
}

/**
 * `employees` — карточка уже есть (заводить второй раз не надо);
 * `users` — карточки нет, но есть учётка (вот откуда взять данные).
 */
export interface MatchSuggestions {
  users: UserMatch[];
  employees: EmployeeMatch[];
}

export interface BulkImportSkipped {
  user_id: number;
  reason: 'user_not_found' | 'no_email' | 'already_linked' | 'email_taken' | 'create_failed';
}

export interface BulkImportResult {
  created: Employee[];
  skipped: BulkImportSkipped[];
  created_count: number;
  skipped_count: number;
}

export type VacancyStatus = 'open' | 'closed' | 'on_hold';

export interface Vacancy {
  id: number;
  title: string;
  department: number | null;
  department_name: string | null;
  description: string;
  requirements: string;
  salary_min: string | null;
  salary_max: string | null;
  status: VacancyStatus;
  created_by: number | null;
  created_by_name: string | null;
  applications_count: number;
  created_at: string;
  updated_at: string;
}

export type ApplicationStatus = 'new' | 'reviewed' | 'interview' | 'offered' | 'rejected' | 'hired';

export interface Application {
  id: number;
  vacancy: number;
  vacancy_title: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  resume: string | null;
  cover_letter: string;
  status: ApplicationStatus;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type LeaveType = 'vacation' | 'sick_leave' | 'day_off' | 'business_trip' | 'unpaid';
export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface TimeRecord {
  id: number;
  employee: number;
  employee_name: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  duration_days: number;
  status: LeaveStatus;
  comment: string;
  approved_by: number | null;
  approved_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export type DocType = 'contract' | 'amendment' | 'order' | 'certificate' | 'other';

/**
 * Документ так, как его отдаёт `GET /api/hr/v1/documents/`
 * (`apps.hr.services.document_service.serialize`).
 *
 * Прежний тип описывал ответ старого Django-монолита: `employee_name`,
 * `file`, `description`, `application*`, `uploaded_by_name`. Ничего этого
 * бэкенд не отдаёт — имена разворачиваются по справочнику сотрудников,
 * описание и ссылка на медиафайл лежат в `metadata`.
 */
export interface HRDocument {
  id: number;
  employee_id: number;
  title: string;
  doc_type: DocType;
  file_path: string;
  file_size: number;
  mime_type: string;
  metadata?: {
    media_file_id?: string;
    original_filename?: string;
    description?: string;
    uploaded_by_user_id?: number;
  } | null;
  uploaded_by: number | null;
  created_at: string;
  updated_at: string;
}

/** Элемент `documents` в ответе `GET /applications/archive/` — урезанная
 * проекция документа (`recruitment_service.archive()`). */
export interface HRArchiveDocument {
  id: number;
  title: string;
  doc_type: DocType;
  employee_id: number;
  created_at: string;
}

/** Элемент `applications` там же: id вакансии без названия, кандидат одной
 * строкой, дата подачи (не обновления). */
export interface HRArchiveApplication {
  id: number;
  vacancy_id: number;
  vacancy_title?: string;
  candidate_name: string;
  candidate_email: string | null;
  status: ApplicationStatus;
  created_at: string;
}

export interface HRArchiveResponse {
  applications: HRArchiveApplication[];
  documents: HRArchiveDocument[];
}

/* ---------- Action Logs ---------- */
export type HRActionType = 'create' | 'update' | 'delete' | 'approve' | 'reject' | 'status_change';
export type HRTargetType = 'employee' | 'department' | 'position' | 'vacancy' | 'application' | 'time_tracking' | 'document';

export interface HRActionLog {
  id: number;
  user: number | null;
  user_name: string;
  employee: number | null;
  employee_name: string | null;
  department: number | null;
  department_name: string | null;
  position: number | null;
  position_title: string | null;
  action: HRActionType;
  target_type: HRTargetType;
  target_id: number | null;
  target_repr: string;
  details: string;
  ip_address: string | null;
  created_at: string;
}


/* ---------- Мастер создания сотрудника: черновик и приказ о приёме (волна 3) ---------- */

/** Поля формы, которые хранит черновик (`backend/apps/hr/schemas.py::EmployeeDraftForm`).
 *  Дата увольнения в мастере не показывается и в черновик не попадает. */
export const EMPLOYEE_DRAFT_FORM_KEYS = [
  'user', 'last_name', 'first_name', 'middle_name', 'email', 'phone', 'department', 'position',
  'date_hired', 'status', 'notes', 'avatar_url', 'personnel_number',
] as const;
export type DraftFormKey = typeof EMPLOYEE_DRAFT_FORM_KEYS[number];

export interface EmployeeDraftData {
  form: Record<DraftFormKey, string | null>;
  /** Только секции, которые вызывающий видит и правит; пустое — `null`. */
  card_t2?: {
    financial?: Record<string, string | null>;
    personal?: Record<string, string | null>;
  };
}

/** Черновик на сервере (`GET employees/draft`). `step` — канонический номер 1…7. */
export interface EmployeeDraftOut {
  step: number;
  data: EmployeeDraftData;
  updated_at: string;
}

/** Заведённый приказ о приёме на кандидата без карточки (`GET orders/hire-candidates`).
 *  Оклада в ответе нет намеренно. */
export interface HireCandidate {
  id: number;
  candidate_name: string;
  effective_date: string | null;
  created_at: string;
  approval_state: 'draft' | 'pending' | 'approved' | 'rejected' | 'rework';
  /** Метка регистрации «№ 12-к от 20.11.2026» или `null` — номера нет. */
  registration: { label: string; [key: string]: unknown } | null;
  position_id: number | null;
  position_name: string | null;
  department_id: number | null;
  department_title: string | null;
  /** У вызывающего есть `edit` на `hr.orders` — связать он вправе. */
  can_link: boolean;
}

/** Что стало с приказом о приёме при создании карточки (`hire_order` ответа `POST employees/`). */
export interface HireOrderResult {
  id: number;
  state: 'draft' | 'pending' | 'approved' | 'rejected' | 'rework';
  linked: boolean;
  history_written: boolean;
  registration: { label: string } | null;
  error?: { code: string; detail: string };
}

/** Ответ создания карточки: сотрудник и итог приказа о приёме (`null` — приказа нет). */
export type EmployeeCreateResult = Employee & { hire_order?: HireOrderResult | null };
