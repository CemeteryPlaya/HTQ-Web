/**
 * Личное дело сотрудника — `/api/hr/v1/employees/<id>/personnel-file`.
 *
 * Чек-лист, реквизиты дела и строки описи отдаёт кадровый домен
 * (`backend/apps/hr/personnel_file/service.py`); сами файлы дела лежат в
 * платформенной файловой подсистеме — владелец `hr.employee`, панель
 * `/api/files/v1/hr.employee/<id>/files/` (`components/files/FilesPanel`).
 */
import api from '@/api/client';
import { API_ENDPOINTS } from '@/api/endpoints';
import { saveBlob } from '@/lib/download';

const HR = `${API_ENDPOINTS.hr}/`;

export const PERSONNEL_FILE_OWNER = 'hr.employee';

export type PersonnelItemStatus =
  | 'present'
  | 'missing'
  | 'none'
  | 'not_required'
  | 'done'
  | 'generated'
  | 'restricted';

export interface PersonnelFileEntry {
  id: number;
  /** Заголовок документа в описи; пусто — название пункта перечня. */
  title: string;
  doc_date: string | null;
  doc_number: string;
  sheets: number | null;
  /** Изъят перед сдачей в архив (документ временного хранения). */
  extracted_at: string | null;
}

export interface PersonnelFileDocument {
  document_id: string;
  file_id: number;
  name: string;
  version_no: number;
  uploaded_at: string;
  uploaded_by_name: string | null;
  entry: PersonnelFileEntry | null;
  /** Подписанный экземпляр кадрового документа (25.11): пункт закрыт им, а
   *  файл живёт в самом документе — `url` ведёт на его карточку. */
  source?: { doc: string; id: number; url: string; caption: string } | null;
}

export interface PersonnelFileItem {
  code: string;
  title: string;
  basis: string;
  hint: string;
  rule: 'always' | 'optional' | 'category' | 'if_any' | 'on_dismissal';
  category: string | null;
  storage: string;
  archive_extract: boolean;
  generated: boolean;
  has_file: boolean;
  /** false — хранится вне личного дела (медицинские справки, п. 466). */
  in_file: boolean;
  /** Пункт без файла, который закрывается данными (раздел «Воинский учёт»),
   *  а не ручной отметкой. */
  auto: 'military_record' | null;
  /** Почему пункт нужен: «Работник младше 18 лет — по дате рождения». */
  reason: string | null;
  sensitive: boolean;
  required: boolean;
  status: PersonnelItemStatus;
  mark: string | null;
  documents: PersonnelFileDocument[];
}

export interface PersonnelFileHead {
  exists: boolean;
  number: string | null;
  opened_at: string | null;
  closed_at: string | null;
  handed_to_archive_at: string | null;
  /** Только РУЧНЫЕ отметки; итог подбора — `PersonnelFile.categories`. */
  categories: string[];
  marks: Record<string, string>;
  note: string;
}

export interface PersonnelHistoryRow {
  id: number;
  event_type: string;
  event_date: string;
  from_department_name: string | null;
  to_department_name: string | null;
  from_position_title: string | null;
  to_position_title: string | null;
  order_number: string;
  comment: string;
}

/** Откуда известна категория: карточка, раздел «Воинский учёт», должность
 *  или ручная отметка; `null` — категория не действует и не отмечена. */
export type CategorySource = 'card' | 'military' | 'position' | 'contract' | 'manual' | null;

/** Категория дела с итогом подбора (`personnel_file/profile.py`). */
export interface PersonnelFileCategory {
  code: string;
  title: string;
  hint: string;
  selected: boolean;
  source: CategorySource;
  /** Без значений: «по дате рождения», «по должности «Кладовщик»». */
  reason: string;
  /** Выведена из данных — ручная отметка на неё не влияет. */
  locked: boolean;
  /** Выводится из личных данных (возраст, гражданство, воинский учёт). */
  personal: boolean;
  /** Может задаваться у должности. */
  position_allowed: boolean;
}

export type Gender = 'male' | 'female';
export type CitizenshipKind = 'kz' | 'foreign' | 'stateless' | 'kandas';

/** Данные для подбора. Значения — только с правом на паспортные данные
 *  (`visible`); без него подбор всё равно считается. */
export interface PersonnelFileProfile {
  visible: boolean;
  gender: Gender | null;
  birth_date: string | null;
  age: number | null;
  age_at_hire: number | null;
  citizenship_kind: CitizenshipKind | null;
  citizenship_text: string | null;
  /** Вид не выбран, но текст гражданства распознан как «гражданин РК». */
  citizenship_recognized: boolean | null;
  military_known: boolean;
  /** Есть действующий трудовой договор — по нему подбираются совместитель и дистанционка. */
  contract_known: boolean;
  position_title: string | null;
  position_categories: string[];
}

/** Где дело: ведётся, ждёт закрытия (уволен), закрыто, передано в архив. */
export type ArchiveState = 'open' | 'to_close' | 'closed' | 'archived';

/** Закрытие и архив (этап 5, `personnel_file/archive.py`). Счёт — по
 *  документам, которые подшиваются в дело и видны вызывающему. */
export interface PersonnelFileArchive {
  state: ArchiveState;
  /** С какого дня закрытое дело ждёт передачи в архив (год после закрытия). */
  due_at: string | null;
  due: boolean;
  documents: number;
  /** Сколько листов в деле; `null` — не у всех документов указано число листов. */
  sheets_total: number | null;
  sheets_missing: number;
  /** Документы временного хранения, ещё не изъятые из дела. */
  to_extract: number;
  extracted: number;
  /** Норма о годе хранения в подразделении — для подсказки. */
  rule: string;
}

/** Срок хранения дела: 75 лет или «Постоянно» (п. 462 Перечня № 279-НҚ). */
export interface PersonnelFileStorage {
  permanent: boolean;
  label: string;
  basis: string;
  reason: string;
}

export interface PersonnelFileRequisites {
  /** Индекс дел «Личные дела» по номенклатуре дел компании. */
  nomenclature_index: string;
  /** Подразделение, которое ведёт личные дела. */
  keeper_unit: string;
}

export interface PersonnelFile {
  employee_id: number;
  employee_name: string;
  company_name: string | null;
  requisites: PersonnelFileRequisites;
  storage: PersonnelFileStorage;
  archive: PersonnelFileArchive;
  /** Табельный номер (этап 3). */
  personnel_number: string | null;
  position_title: string | null;
  department_name: string | null;
  hire_date: string | null;
  termination_date: string | null;
  employee_status: string;
  dismissed: boolean;
  file: PersonnelFileHead;
  categories: PersonnelFileCategory[];
  profile: PersonnelFileProfile;
  blocks: { block: number; title: string; items: PersonnelFileItem[] }[];
  separate: { title: string; note: string }[];
  summary: { missing: number; present: number; done: number };
  history: PersonnelHistoryRow[];
  owner_type: string;
  can_edit: boolean;
  sensitive_visible: boolean;
}

export interface PersonnelFilePatch {
  number?: string | null;
  opened_at?: string | null;
  categories?: string[];
  marks?: Record<string, string | null>;
  note?: string;
}

export interface PersonnelFileEntryPatch {
  title?: string | null;
  doc_date?: string | null;
  doc_number?: string | null;
  sheets?: number | null;
  extracted_at?: string | null;
}

export interface PersonnelFileSettings extends PersonnelFileRequisites {
  optional_items: { code: string; title: string; basis: string; hint: string; enabled: boolean }[];
}

export const personnelFileKey = (employeeId: number) => ['hr-personnel-file', employeeId] as const;
export const PERSONNEL_FILE_SETTINGS_KEY = ['hr-personnel-file-settings'] as const;

export const fetchPersonnelFile = async (employeeId: number): Promise<PersonnelFile> =>
  (await api.get<PersonnelFile>(`${HR}employees/${employeeId}/personnel-file`)).data;

export const patchPersonnelFile = async (
  employeeId: number,
  body: PersonnelFilePatch,
): Promise<PersonnelFile> =>
  (await api.patch<PersonnelFile>(`${HR}employees/${employeeId}/personnel-file`, body)).data;

export const patchPersonnelFileEntry = async (
  employeeId: number,
  entryId: number,
  body: PersonnelFileEntryPatch,
): Promise<PersonnelFileEntry> =>
  (await api.patch<PersonnelFileEntry>(
    `${HR}employees/${employeeId}/personnel-file/entries/${entryId}`, body,
  )).data;

export const fetchPersonnelFileSettings = async (): Promise<PersonnelFileSettings> =>
  (await api.get<PersonnelFileSettings>(`${HR}personnel-file/settings`)).data;

export const putPersonnelFileSettings = async (optionalItems: string[]): Promise<PersonnelFileSettings> =>
  (await api.put<PersonnelFileSettings>(`${HR}personnel-file/settings`, {
    optional_items: optionalItems,
  })).data;

/** Реквизиты обложки и описи; состав дела не трогает (сервер: `null` — не менять). */
export const putPersonnelFileRequisites = async (
  body: Partial<PersonnelFileRequisites>,
): Promise<PersonnelFileSettings> =>
  (await api.put<PersonnelFileSettings>(`${HR}personnel-file/settings`, body)).data;

/* ── Этап 5: закрытие дела и архив ─────────────────────────────────────── */

export type PersonnelFileAction = 'close' | 'reopen' | 'extract' | 'archive' | 'unarchive';

/** Действие с делом; `on` — дата (закрытия, изъятия, передачи). Ответ — всё дело. */
export const personnelFileAction = async (
  employeeId: number,
  action: PersonnelFileAction,
  on?: string,
): Promise<PersonnelFile> =>
  (await api.post<PersonnelFile>(
    `${HR}employees/${employeeId}/personnel-file/${action}`, on ? { on } : {},
  )).data;

/** Бланки дела в xlsx: личная карточка Т-2 и три бланка для архива. */
export type PersonnelFileForm = 't2' | 'cover' | 'inventory' | 'certification';

export async function downloadPersonnelFileForm(
  employeeId: number, form: PersonnelFileForm, fileName: string,
): Promise<void> {
  const res = await api.get(`${HR}employees/${employeeId}/personnel-file/${form}.xlsx`, {
    responseType: 'blob',
  });
  saveBlob(res.data as Blob, fileName);
}

/** Журнал учёта личных дел (область — как у реестра). */
export async function downloadPersonnelFilesJournal(fileName: string): Promise<void> {
  const res = await api.get(`${HR}personnel-files/journal.xlsx`, { responseType: 'blob' });
  saveBlob(res.data as Blob, fileName);
}

/* ── Старый реестр «Документы» после переноса в дела ───────────────────── */

export interface LegacyDocumentsState {
  /** Реестр только для чтения: документы ведутся в личном деле. */
  readonly: boolean;
  total: number;
  moved: number;
}

export const LEGACY_DOCUMENTS_STATE_KEY = ['hr-documents-state'] as const;

export const fetchLegacyDocumentsState = async (): Promise<LegacyDocumentsState> =>
  (await api.get<LegacyDocumentsState>(`${HR}documents/state`)).data;

/* ── Реестр личных дел (пункт меню «Личные дела») ──────────────────────── */

export interface PersonnelFileRow {
  employee_id: number;
  full_name: string;
  personnel_number: string | null;
  position_title: string | null;
  department_name: string | null;
  /** Где работает (25.11): `null` — центральный офис, иначе объект. */
  site_id: number | null;
  site_name: string | null;
  status: string;
  dismissed: boolean;
  termination_date: string | null;
  number: string | null;
  opened_at: string | null;
  closed_at: string | null;
  handed_to_archive_at: string | null;
  archive_state: ArchiveState;
  /** С какого дня закрытое дело ждёт передачи в архив. */
  archive_due_at: string | null;
  archive_due: boolean;
  storage_permanent: boolean;
  categories: string[];
  missing: number;
  present: number;
}

export const PERSONNEL_FILES_KEY = ['hr-personnel-files'] as const;

export const fetchPersonnelFiles = async (): Promise<PersonnelFileRow[]> =>
  (await api.get<PersonnelFileRow[]>(`${HR}personnel-files`)).data;

/* ── Этап 3: трудовой договор и ЕСУТД ──────────────────────────────────── */

export type EsutdStatus = 'registered' | 'pending' | 'overdue';

/** Срок и состояние внесения одного события в ЕСУТД (`personnel_file/esutd.py`). */
export interface EsutdState {
  rule: 'conclusion' | 'change' | 'extension' | 'termination' | 'reinstatement';
  label: string;
  event_date: string;
  deadline: string | null;
  registered_at: string | null;
  status: EsutdStatus;
  /** Внесено позже срока (или срок уже прошёл). */
  late: boolean;
  /** pending — дней до срока, overdue — дней просрочки. */
  days: number;
}

export type ContractKind = 'indefinite' | 'fixed_term' | 'specific_work' | 'replacement' | 'seasonal';
export type EmploymentType = 'main' | 'internal_part_time' | 'external_part_time';
export type WorkMode = 'on_site' | 'remote' | 'combined';
export type AmendmentKind = 'change' | 'extension' | 'reinstatement';
export type ContractState = 'active' | 'upcoming' | 'expired' | 'terminated';

export interface ContractAmendment {
  id: number;
  number: string;
  signed_at: string;
  effective_date: string | null;
  kind: AmendmentKind;
  kind_label: string;
  subject: string;
  new_end_date: string | null;
  esutd: EsutdState;
  can_delete: boolean;
}

export interface EmploymentContract {
  id: number;
  number: string;
  signed_at: string;
  start_date: string;
  kind: ContractKind;
  kind_label: string;
  end_date: string | null;
  /** Срок с учётом продлений. */
  effective_end_date: string | null;
  probation_months: number | null;
  employment_type: EmploymentType;
  employment_type_label: string;
  work_mode: WorkMode;
  work_mode_label: string;
  terminated_at: string | null;
  termination_basis: string;
  state: ContractState;
  /** Договор не прекращён, но сотрудник уволен — срок прекращения уже идёт. */
  termination_from_dismissal: boolean;
  esutd: { conclusion: EsutdState; termination: EsutdState | null };
  amendments: ContractAmendment[];
  can_delete: boolean;
}

export interface EmployeeContracts {
  personnel_number: string | null;
  contracts: EmploymentContract[];
  /** Сколько событий по договорам ещё не внесено в ЕСУТД. */
  esutd_pending: number;
}

export interface EmploymentContractInput {
  number?: string;
  signed_at?: string;
  start_date?: string;
  kind?: ContractKind;
  end_date?: string | null;
  probation_months?: number | null;
  employment_type?: EmploymentType;
  work_mode?: WorkMode;
  esutd_registered_at?: string | null;
  terminated_at?: string | null;
  termination_basis?: string;
  esutd_termination_registered_at?: string | null;
}

export interface ContractAmendmentInput {
  number?: string;
  signed_at?: string;
  effective_date?: string | null;
  kind?: AmendmentKind;
  subject?: string;
  new_end_date?: string | null;
  esutd_registered_at?: string | null;
}

export const contractsKey = (employeeId: number) => ['hr-contracts', employeeId] as const;

const contractsUrl = (employeeId: number) => `${HR}employees/${employeeId}/contracts`;

export const fetchContracts = async (employeeId: number): Promise<EmployeeContracts> =>
  (await api.get<EmployeeContracts>(contractsUrl(employeeId))).data;

export const createContract = async (
  employeeId: number, body: EmploymentContractInput,
): Promise<EmployeeContracts> => (await api.post<EmployeeContracts>(contractsUrl(employeeId), body)).data;

export const patchContract = async (
  employeeId: number, contractId: number, body: EmploymentContractInput,
): Promise<EmployeeContracts> =>
  (await api.patch<EmployeeContracts>(`${contractsUrl(employeeId)}/${contractId}`, body)).data;

export const deleteContract = async (employeeId: number, contractId: number): Promise<EmployeeContracts> =>
  (await api.delete<EmployeeContracts>(`${contractsUrl(employeeId)}/${contractId}`)).data;

export const createAmendment = async (
  employeeId: number, contractId: number, body: ContractAmendmentInput,
): Promise<EmployeeContracts> =>
  (await api.post<EmployeeContracts>(`${contractsUrl(employeeId)}/${contractId}/amendments`, body)).data;

export const patchAmendment = async (
  employeeId: number, contractId: number, amendmentId: number, body: ContractAmendmentInput,
): Promise<EmployeeContracts> =>
  (await api.patch<EmployeeContracts>(
    `${contractsUrl(employeeId)}/${contractId}/amendments/${amendmentId}`, body,
  )).data;

export const deleteAmendment = async (
  employeeId: number, contractId: number, amendmentId: number,
): Promise<EmployeeContracts> =>
  (await api.delete<EmployeeContracts>(
    `${contractsUrl(employeeId)}/${contractId}/amendments/${amendmentId}`,
  )).data;

/** Строка реестра «Что внести в ЕСУТД». */
export interface EsutdRow extends EsutdState {
  key: string;
  kind: 'conclusion' | 'amendment' | 'termination';
  employee_id: number;
  employee_name: string;
  position_title: string | null;
  department_name: string | null;
  contract_id: number;
  amendment_id: number | null;
  document: string;
}

export const ESUTD_KEY = ['hr-esutd'] as const;

export const fetchEsutd = async (): Promise<{ items: EsutdRow[]; can_edit: boolean }> =>
  (await api.get<{ items: EsutdRow[]; can_edit: boolean }>(`${HR}esutd`)).data;

/** Отметить, что событие внесено в ЕСУТД: поле отметки зависит от события. */
export async function markEsutd(row: Pick<EsutdRow, 'kind' | 'employee_id' | 'contract_id' | 'amendment_id'>,
  registeredAt: string): Promise<EmployeeContracts> {
  if (row.kind === 'amendment' && row.amendment_id != null) {
    return patchAmendment(row.employee_id, row.contract_id, row.amendment_id,
      { esutd_registered_at: registeredAt });
  }
  return patchContract(row.employee_id, row.contract_id, row.kind === 'termination'
    ? { esutd_termination_registered_at: registeredAt }
    : { esutd_registered_at: registeredAt });
}

/** Категории дела, которые задаются у должности (`Position.personnel_file_categories`);
 *  тот же набор, что `catalog.POSITION_CATEGORIES` бэкенда. */
export const POSITION_CATEGORIES = ['mol', 'secret', 'minors', 'medical', 'dispensary'] as const;
export type PositionCategory = typeof POSITION_CATEGORIES[number];

/* ── Этап 2: воинский учёт, анкета Т-2, печать Т-2 ─────────────────────── */

export type MilitaryStatus = 'liable' | 'conscript' | 'not_liable';

export interface MilitaryRecord {
  exists: boolean;
  status: MilitaryStatus;
  status_label: string;
  reserve_category: string;
  rank: string;
  composition: string;
  specialty_code: string;
  fitness: string;
  commissariat: string;
  special_registration: string;
  document: string;
  removed_at: string | null;
  removal_reason: string;
}

export type MilitaryRecordInput = Omit<MilitaryRecord, 'exists' | 'status_label'>;

export const militaryKey = (employeeId: number) => ['hr-military', employeeId] as const;

export const fetchMilitary = async (employeeId: number): Promise<MilitaryRecord> =>
  (await api.get<MilitaryRecord>(`${HR}employees/${employeeId}/military`)).data;

export const putMilitary = async (employeeId: number, body: MilitaryRecordInput): Promise<MilitaryRecord> =>
  (await api.put<MilitaryRecord>(`${HR}employees/${employeeId}/military`, body)).data;

/** Строка анкеты Т-2: поля раздела, постоянный ключ строки и вложения (24.11).
 *  `files` — `document_id` документов личного дела (`hr.employee`), приложенных
 *  к записи; сам файл лежит в пункте дела. `id` без значения выдаёт сервер. */
export type GroupRow = Record<string, string | number | null | string[] | undefined> & {
  id?: string;
  files?: string[];
};

/** Повторяемые группы Т-2 (`/employees/<id>/card/groups`, право — узел
 *  `hr.employees.family`). Строки — свободные словари: бэкенд хранит их JSON.
 *  Обучения здесь нет с этапа C учёта — оно в разделе «Обучение» (`Training`). */
export interface EmployeeGroups {
  education: GroupRow[];
  experience: GroupRow[];
  relatives: GroupRow[];
}

/* ── обучение с деньгами (раздел 5 Т-2, учёт по запросу ФД, этап C) ──── */

export type TrainingPayer = 'company' | 'employee' | 'shared';
export type TrainingPaymentMethod = 'none' | 'invoice' | 'accountable' | 'reimbursement';

/** Позиция «Начислений» по обучению — как у кадрового документа. */
export interface TrainingPayroll {
  item_id: number;
  status: 'handed' | 'accrued';
  month: string;
  month_label: string;
  amount: string | null;
  accrued_at: string | null;
  actual_amount: string | null;
}

export interface Training {
  id: number;
  employee_id: number;
  course: string;
  organization: string;
  date_from: string | null;
  date_to: string | null;
  document: string;
  note: string;
  /** Договор обучения (ст. 116, 118 ТК РК) и срок отработки. */
  agreement_number: string;
  agreement_date: string | null;
  workoff_from: string | null;
  workoff_to: string | null;
  refund_rule: 'pro_rata' | 'none';
  refund_rule_label: string;
  /** Денег нет в ответе без права «Зарплата и премия». */
  money_hidden: boolean;
  cost?: string | null;
  payer?: TrainingPayer;
  payer_label?: string;
  company_share?: string;
  company_cost?: string | null;
  payment?: TrainingPaymentMethod;
  payment_label?: string;
  invoice?: {
    number: string; status: string; status_label: string; amount: string | null;
    paid: string | null; checked_at: string | null;
  } | null;
  /** Сколько работник возмещает при увольнении `on` (уволен — его дата, иначе сегодня). */
  refund?: { on: string; amount: string; dismissed: boolean } | null;
  payroll?: { reimbursement: TrainingPayroll | null; refund: TrainingPayroll | null };
  payroll_available?: boolean;
}

export interface TrainingList {
  items: Training[];
  sees_money: boolean;
  edits_money: boolean;
  payroll_available: boolean;
}

export type TrainingBody = Partial<Record<
  'course' | 'organization' | 'date_from' | 'date_to' | 'document' | 'note' | 'cost' | 'payer'
  | 'company_share' | 'payment' | 'bpp_invoice_number' | 'agreement_number' | 'agreement_date'
  | 'workoff_from' | 'workoff_to' | 'refund_rule', string | null>>;

export const trainingsKey = (employeeId: number) => ['hr-trainings', employeeId] as const;

const trainingsUrl = (employeeId: number) => `${HR}employees/${employeeId}/trainings`;

export const fetchTrainings = async (employeeId: number): Promise<TrainingList> =>
  (await api.get<TrainingList>(trainingsUrl(employeeId))).data;

export const createTraining = async (employeeId: number, body: TrainingBody): Promise<Training> =>
  (await api.post<Training>(trainingsUrl(employeeId), body)).data;

export const patchTraining = async (employeeId: number, id: number, body: TrainingBody): Promise<Training> =>
  (await api.patch<Training>(`${trainingsUrl(employeeId)}/${id}`, body)).data;

export const deleteTraining = async (employeeId: number, id: number): Promise<void> => {
  await api.delete(`${trainingsUrl(employeeId)}/${id}`);
};

export const refreshTrainingInvoice = async (employeeId: number, id: number): Promise<Training> =>
  (await api.post<Training>(`${trainingsUrl(employeeId)}/${id}/refresh-invoice`)).data;

/** Возмещение работнику (`reimbursement`) или удержание при увольнении (`refund`). */
export const handOverTraining = async (
  employeeId: number, id: number, purpose: 'reimbursement' | 'refund', month: string,
): Promise<Training> =>
  (await api.post<Training>(`${trainingsUrl(employeeId)}/${id}/payroll`, { purpose, month })).data;

export const withdrawTraining = async (
  employeeId: number, id: number, purpose: 'reimbursement' | 'refund',
): Promise<Training> =>
  (await api.delete<Training>(`${trainingsUrl(employeeId)}/${id}/payroll`, { params: { purpose } })).data;

export const groupsKey = (employeeId: number) => ['hr-card-groups', employeeId] as const;

export const fetchCardGroups = async (employeeId: number): Promise<EmployeeGroups> =>
  (await api.get<EmployeeGroups>(`${HR}employees/${employeeId}/card/groups`)).data;

export const putCardGroups = async (employeeId: number, groups: EmployeeGroups): Promise<EmployeeGroups> =>
  (await api.put<EmployeeGroups>(`${HR}employees/${employeeId}/card/groups`, groups)).data;

/** Личная карточка Т-2 в xlsx: разделы — по правам вызывающего (сервер). */
export const downloadT2 = (employeeId: number, fileName: string): Promise<void> =>
  downloadPersonnelFileForm(employeeId, 't2', fileName);
