/**
 * Описание семи типов кадровых документов для экрана «Кадровые документы»:
 * узел прав, поля формы и строка-сводка для реестра. Поля и правила — те же,
 * что у схем бэкенда (`apps/hr/schemas.py`, раздел «Кадровые документы»);
 * проверки содержания (приказ о переводе — про работающего, порядок дат,
 * год строки графика) делает сервер.
 */
import type { HrDoc, HrDocKey, RegistrationJournal } from '@/api/hrDocs';
import { fromIsoDate } from '@/components/ui/date-input';

export type FieldKind =
  | 'employee' | 'position' | 'department' | 'site' | 'text' | 'textarea' | 'date' | 'select' | 'money'
  | 'year';

export interface FieldDef {
  name: string;
  kind: FieldKind;
  label: string;
  fallback: string;
  required?: boolean;
  /** `select`: значения кода бэкенда и подписи по умолчанию. */
  options?: readonly (readonly [string, string])[];
  /** Поле показывается, только если условие по форме выполнено. */
  showIf?: (form: Record<string, string>) => boolean;
  /** Оклад: только держателю права «Зарплата и премия». */
  salary?: boolean;
  wide?: boolean;
  hint?: string;
}

export interface DocConfig {
  key: HrDocKey;
  /** Узел прав (`access/0032`). */
  node: 'hr.orders' | 'hr.incentives' | 'hr.absences';
  tabKey: string;
  tabFallback: string;
  newKey: string;
  newFallback: string;
  approvable: boolean;
  /** Документ про одного сотрудника (у графика отпусков — строки). */
  perEmployee: boolean;
  fields: FieldDef[];
  summary: (row: HrDoc) => string;
  /** Денежная колонка реестра и её итог (учёт по запросу ФД). `salary` —
   *  оклад: колонка и итог только держателю права «Зарплата и премия». */
  money?: { field: string; label: string; fallback: string; salary?: boolean };
  /** Поле вида — отбор «Вид» (у взыскания — тяжесть). */
  kindField?: string;
  /** Срок «с/по» — в итогах число дней. */
  hasDays?: boolean;
  /** Журнал регистрации типа — копия `DocSpec.journal` бэкенда (там
   *  соответствие сторожит `test_journal_mapping_is_frozen`). */
  journal: RegistrationJournal;
  /** Передаётся в бухгалтерию («Начисления», `DocSpec.payroll_purpose`). */
  payroll?: boolean;
}

const s = (value: unknown) => (value == null ? '' : String(value));
const period = (row: HrDoc) =>
  `${fromIsoDate(s(row.date_from))}–${fromIsoDate(s(row.date_to))} (${s(row.days)} дн.)`;

/** «1 250 000 ₸» — денежное значение сервера (строка `"1250000.00"`). */
export const money = (value: unknown) =>
  value == null || value === '' ? '' : `${Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₸`;

const EMPLOYEE: FieldDef = {
  name: 'employee_id', kind: 'employee', label: 'hr.docs.fields.employee', fallback: 'Сотрудник', required: true,
};
const BASIS: FieldDef = {
  name: 'basis', kind: 'text', label: 'hr.docs.fields.basis', fallback: 'Основание (приказ, заявление)',
};
const COMMENT: FieldDef = {
  name: 'comment', kind: 'textarea', label: 'hr.docs.fields.comment', fallback: 'Комментарий', wide: true,
};

export const DOC_CONFIGS: DocConfig[] = [
  {
    key: 'orders', node: 'hr.orders', approvable: true, perEmployee: true, journal: 'personnel',
    tabKey: 'hr.docs.tabs.orders', tabFallback: 'Приказы',
    newKey: 'hr.docs.new.orders', newFallback: 'Новый приказ',
    fields: [
      { name: 'kind', kind: 'select', label: 'hr.docs.fields.orderKind', fallback: 'Вид приказа', required: true,
        options: [['hire', 'Приём'], ['transfer', 'Перевод'], ['dismiss', 'Увольнение']] },
      { ...EMPLOYEE, required: false, label: 'hr.docs.fields.employeeOrder', fallback: 'Сотрудник (если уже в штате)' },
      { name: 'candidate_name', kind: 'text', label: 'hr.docs.fields.candidate', fallback: 'ФИО кандидата',
        showIf: (form) => form.kind === 'hire' && !form.employee_id,
        hint: 'Карточку сотрудника по приказу система не заводит — её создают в «Сотрудниках».' },
      { name: 'position_id', kind: 'position', label: 'hr.docs.fields.position', fallback: 'Должность', required: true },
      { name: 'department_id', kind: 'department', label: 'hr.docs.fields.department', fallback: 'Подразделение', required: true },
      // Объект перевода или приёма (24.11): «Применить к карточке» переносит
      // его в карточку сотрудника; пусто — объект в карточке не меняется.
      { name: 'site_id', kind: 'site', label: 'hr.docs.fields.site', fallback: 'Объект',
        showIf: (form) => form.kind === 'transfer' || form.kind === 'hire',
        hint: 'Если сотрудник будет работать на объекте проекта. Пусто — объект в карточке не меняется.' },
      { name: 'effective_date', kind: 'date', label: 'hr.docs.fields.effectiveDate', fallback: 'Дата вступления', required: true },
      { name: 'salary', kind: 'money', label: 'hr.docs.fields.salary', fallback: 'Оклад, ₸', salary: true },
      BASIS, COMMENT,
    ],
    summary: (row) => `${s(row.kind_label)}: ${s(row.employee_name ?? row.candidate_name)} → ${s(row.position_name)}, с ${fromIsoDate(s(row.effective_date))}`,
    money: { field: 'salary', label: 'hr.docs.fields.salary', fallback: 'Оклад, ₸', salary: true },
    kindField: 'kind',
  },
  {
    key: 'bonuses', node: 'hr.incentives', approvable: true, perEmployee: true, journal: 'incentive',
    tabKey: 'hr.docs.tabs.bonuses', tabFallback: 'Премии',
    newKey: 'hr.docs.new.bonuses', newFallback: 'Новая премия',
    fields: [
      EMPLOYEE,
      { name: 'kind', kind: 'select', label: 'hr.docs.fields.bonusKind', fallback: 'Вид премии', required: true,
        options: [['one_time', 'Разовая'], ['kpi', 'По KPI'], ['annual', 'Годовая']] },
      { name: 'amount', kind: 'money', label: 'hr.docs.fields.amount', fallback: 'Сумма, ₸', required: true },
      { name: 'period', kind: 'text', label: 'hr.docs.fields.period', fallback: 'Период (например, 2026-Q3)' },
      BASIS, COMMENT,
    ],
    summary: (row) => [s(row.kind_label), s(row.period)].filter(Boolean).join(' · '),
    money: { field: 'amount', label: 'hr.docs.fields.amount', fallback: 'Сумма, ₸' },
    kindField: 'kind',
    payroll: true,
  },
  {
    key: 'awards', node: 'hr.incentives', approvable: false, perEmployee: true, journal: 'incentive',
    tabKey: 'hr.docs.tabs.awards', tabFallback: 'Поощрения',
    newKey: 'hr.docs.new.awards', newFallback: 'Новое поощрение',
    fields: [
      EMPLOYEE,
      { name: 'kind', kind: 'select', label: 'hr.docs.fields.awardKind', fallback: 'Вид поощрения', required: true,
        options: [['gratitude', 'Благодарность'], ['certificate', 'Почётная грамота'], ['gift', 'Ценный подарок'],
          ['state_award', 'Государственная награда'], ['honorary_title', 'Почётное звание'],
          ['academic_degree', 'Учёная степень']] },
      { name: 'title', kind: 'text', label: 'hr.docs.fields.awardTitle', fallback: 'Наименование' },
      { name: 'awarded_at', kind: 'date', label: 'hr.docs.fields.awardedAt', fallback: 'Дата', required: true },
      BASIS,
      { name: 'note', kind: 'textarea', label: 'hr.docs.fields.note', fallback: 'Примечание', wide: true },
    ],
    summary: (row) => [s(row.kind_label), s(row.title)].filter(Boolean).join(': '),
    kindField: 'kind',
  },
  {
    key: 'reprimands', node: 'hr.incentives', approvable: true, perEmployee: true, journal: 'discipline',
    tabKey: 'hr.docs.tabs.reprimands', tabFallback: 'Взыскания',
    newKey: 'hr.docs.new.reprimands', newFallback: 'Новое взыскание',
    fields: [
      EMPLOYEE,
      { name: 'severity', kind: 'select', label: 'hr.docs.fields.severity', fallback: 'Вид взыскания', required: true,
        options: [['remark', 'Замечание'], ['reprimand', 'Выговор'], ['severe', 'Строгий выговор']] },
      { name: 'event_date', kind: 'date', label: 'hr.docs.fields.eventDate', fallback: 'Дата проступка', required: true },
      { name: 'reason', kind: 'textarea', label: 'hr.docs.fields.reason', fallback: 'Проступок — за что взыскание', required: true, wide: true },
      BASIS,
    ],
    summary: (row) => `${s(row.severity_label)}: ${s(row.reason)}`,
    kindField: 'severity',
  },
  {
    key: 'leave-requests', node: 'hr.absences', approvable: true, perEmployee: true, journal: 'leave',
    tabKey: 'hr.docs.tabs.leaveRequests', tabFallback: 'Отпуска',
    newKey: 'hr.docs.new.leaveRequests', newFallback: 'Новое заявление на отпуск',
    fields: [
      EMPLOYEE,
      { name: 'kind', kind: 'select', label: 'hr.docs.fields.leaveKind', fallback: 'Вид отпуска', required: true,
        options: [['annual', 'Ежегодный оплачиваемый'], ['unpaid', 'Без содержания'], ['sick', 'По болезни'],
          ['study', 'Учебный'], ['parental', 'По уходу за ребёнком']] },
      { name: 'date_from', kind: 'date', label: 'hr.docs.fields.dateFrom', fallback: 'С', required: true },
      { name: 'date_to', kind: 'date', label: 'hr.docs.fields.dateTo', fallback: 'По (включительно)', required: true },
      BASIS, COMMENT,
    ],
    summary: (row) => `${s(row.kind_label)}, ${period(row)}`,
    kindField: 'kind',
    hasDays: true,
  },
  {
    key: 'business-trips', node: 'hr.absences', approvable: true, perEmployee: true, journal: 'trip',
    tabKey: 'hr.docs.tabs.businessTrips', tabFallback: 'Командировки',
    newKey: 'hr.docs.new.businessTrips', newFallback: 'Новая командировка',
    fields: [
      EMPLOYEE,
      // Объект компании (25.11): сотрудник ЦО едет на объект. Место без
      // подписи сервер берёт из объекта; без объекта нужно место.
      { name: 'site_id', kind: 'site', label: 'hr.docs.fields.tripSite', fallback: 'Объект компании',
        hint: 'Если командировка на объект компании. Место назначения подставится по объекту.' },
      { name: 'destination', kind: 'text', label: 'hr.docs.fields.destination', fallback: 'Место командировки',
        hint: 'Не на объект — укажите город и организацию.' },
      { name: 'country', kind: 'text', label: 'hr.docs.fields.country', fallback: 'Страна (код, пусто — Казахстан)' },
      { name: 'purpose', kind: 'text', label: 'hr.docs.fields.purpose', fallback: 'Цель', wide: true },
      { name: 'date_from', kind: 'date', label: 'hr.docs.fields.dateFrom', fallback: 'С', required: true },
      { name: 'date_to', kind: 'date', label: 'hr.docs.fields.dateTo', fallback: 'По (включительно)', required: true },
      { name: 'estimated_cost', kind: 'money', label: 'hr.docs.fields.estimatedCost', fallback: 'Смета, ₸' },
      BASIS,
    ],
    summary: (row) => `${s(row.destination)}, ${period(row)}`,
    money: { field: 'estimated_cost', label: 'hr.docs.fields.estimatedCost', fallback: 'Смета, ₸' },
    hasDays: true,
    payroll: true,
  },
  {
    key: 'vacation-schedules', node: 'hr.absences', approvable: true, perEmployee: false, journal: 'leave',
    tabKey: 'hr.docs.tabs.vacationSchedules', tabFallback: 'График отпусков',
    newKey: 'hr.docs.new.vacationSchedules', newFallback: 'Новый график отпусков',
    fields: [
      { name: 'year', kind: 'year', label: 'hr.docs.fields.year', fallback: 'Год', required: true },
      BASIS, COMMENT,
    ],
    summary: (row) => `${s(row.lines_count)} строк`,
  },
];

export const CONFIG: Record<HrDocKey, DocConfig> =
  Object.fromEntries(DOC_CONFIGS.map((c) => [c.key, c])) as Record<HrDocKey, DocConfig>;

/** Варианты отбора «Вид» — те же коды и ключи подписей, что у поля формы
 *  (`hr.docs.options.<поле>.<код>`). */
export function kindOptions(config: DocConfig): { code: string; labelKey: string; fallback: string }[] {
  const field = config.fields.find((f) => f.name === config.kindField);
  if (!field?.options) return [];
  const base = field.label.replace('.fields.', '.options.');
  return field.options.map(([code, fallback]) => ({ code, labelKey: `${base}.${code}`, fallback }));
}

/** Форма — строки; значения документа приводятся к строкам один раз. */
export function formFromDoc(config: DocConfig, doc: HrDoc | null, defaults: Record<string, string> = {}) {
  const form: Record<string, string> = {};
  for (const field of config.fields) {
    const raw = doc ? doc[field.name] : undefined;
    form[field.name] = raw == null ? (defaults[field.name] ?? '') : String(raw);
  }
  if (!doc) {
    // Значения по умолчанию у выпадающих списков — первый вариант.
    for (const field of config.fields) {
      if (field.kind === 'select' && !form[field.name] && field.options) form[field.name] = field.options[0][0];
    }
  }
  return form;
}

const NUMERIC: FieldKind[] = ['employee', 'position', 'department', 'site', 'year'];
const TEXTUAL: FieldKind[] = ['text', 'textarea'];

/** Обязательные поля, которые видны в форме и пусты, — их подписи. */
export function missingRequired(config: DocConfig, form: Record<string, string>, salary: boolean): FieldDef[] {
  return config.fields.filter((field) => field.required
    && !(field.salary && !salary)
    && !(field.showIf && !field.showIf(form))
    && !(form[field.name] ?? '').trim());
}

/** Тело запроса. Создание — пустые поля не шлются (у сервера свои
 *  умолчания); правка (`initial`) — только изменённое, очищенное поле —
 *  пустой строкой у текста и `null` у остальных. Числа — числами, у сумм
 *  запятая — десятичная точка. */
export function bodyFromForm(
  config: DocConfig, form: Record<string, string>, opts: { initial?: Record<string, string>; salary: boolean },
): Record<string, string | number | null> {
  const body: Record<string, string | number | null> = {};
  for (const field of config.fields) {
    if (field.salary && !opts.salary) continue;
    if (field.showIf && !field.showIf(form)) continue;
    if (opts.initial && opts.initial[field.name] === form[field.name]) continue;
    const value = (form[field.name] ?? '').trim();
    if (value === '') {
      if (opts.initial) body[field.name] = TEXTUAL.includes(field.kind) ? '' : null;
      continue;
    }
    if (NUMERIC.includes(field.kind)) body[field.name] = Number(value);
    else if (field.kind === 'money') body[field.name] = value.replace(/\s/g, '').replace(',', '.');
    else body[field.name] = value;
  }
  return body;
}
