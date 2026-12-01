/**
 * Мастер создания сотрудника — чистые помощники (волна 3, п.16–17; спека
 * §2.5 п.2–4, §2.6 п.2–3).
 *
 * Шаги нумеруются канонически 1…7 (1 учётная запись, 2 ФИО и контакты,
 * 3 отдел и должность, 4 приём, 5 финансы, 6 личные данные Т-2, 7 проверка):
 * номер шага в черновике не зависит от того, какие шаги видны вызывающему.
 * Шаги 5 и 6 видны, только если секция Т-2 и видна, и правится — то же
 * условие, что у формы правки (`editableSections`).
 *
 * Тексты ошибок и подписи — через переданный `t` (G-7): функция остаётся
 * чистой, а сторож словаря видит ключи в тестах (`steps.test.ts`).
 */
import type { CardT2Section } from '@/api/hr';
import {
  SECTION_FIELDS, SECTION_NODE, T2_SECTIONS, emptyT2Form, validateT2Money, type T2FormState,
} from '@/components/hr/cardT2Fields';
import {
  EMPLOYEE_DRAFT_FORM_KEYS, type DraftFormKey, type EmployeeDraftData, type HireCandidate,
} from '@/types/hr';

export type Translate = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

/** Значения статуса формы → допустимые бэкендом. «Уволен» — два значения формы. */
export const STATUS_TO_BACKEND: Record<string, 'active' | 'inactive' | 'terminated'> = {
  active: 'active',
  on_leave: 'inactive',
  inactive: 'inactive',
  dismissed: 'terminated',
  terminated: 'terminated',
};

/** Пустая форма. Функция, а не константа: объект уходит в состояние, и
 *  общая ссылка на всех трёх сбросах рано или поздно кого-нибудь укусит. */
export const blankForm = () => ({
  user: 'none',
  position: 'none',
  department: 'none',
  phone: '',
  date_hired: '',
  date_dismissed: '',
  status: 'active',
  notes: '',
  // ФИО и почта — собственные поля карточки. Раньше их брали из выбранной
  // учётки в момент отправки, и завести сотрудника без учётки было нельзя
  // в принципе.
  last_name: '',
  first_name: '',
  middle_name: '',
  email: '',
  avatar_url: '',
  personnel_number: '',
});

export type EmployeeForm = ReturnType<typeof blankForm>;

export type StepKey = 'account' | 'contacts' | 'placement' | 'hire' | 'financial' | 'personal' | 'review';

export const CANONICAL_STEPS: readonly { step: number; key: StepKey; titleKey: string; fallback: string }[] = [
  { step: 1, key: 'account', titleKey: 'hr.pages.employees.wizard.steps.account', fallback: 'Учётная запись' },
  { step: 2, key: 'contacts', titleKey: 'hr.pages.employees.wizard.steps.contacts', fallback: 'ФИО и контакты' },
  { step: 3, key: 'placement', titleKey: 'hr.pages.employees.wizard.steps.placement', fallback: 'Отдел и должность' },
  { step: 4, key: 'hire', titleKey: 'hr.pages.employees.wizard.steps.hire', fallback: 'Приём' },
  { step: 5, key: 'financial', titleKey: 'hr.pages.employees.wizard.steps.financial', fallback: 'Финансы' },
  { step: 6, key: 'personal', titleKey: 'hr.pages.employees.wizard.steps.personal', fallback: 'Личные данные Т-2' },
  { step: 7, key: 'review', titleKey: 'hr.pages.employees.wizard.steps.review', fallback: 'Проверка' },
];

export const REVIEW_STEP = 7;

/** Секции Т-2, которые мастер показывает и пишет: `view` и `edit` узла секции. */
export function editableT2Sections(
  permissions: { can: (node: string, flag: 'view' | 'edit') => boolean },
): CardT2Section[] {
  return T2_SECTIONS.filter((section) => {
    const node = SECTION_NODE[section];
    return node !== undefined && permissions.can(node, 'view') && permissions.can(node, 'edit');
  });
}

/** Видимые канонические шаги: 5 и 6 — только при своей секции. */
export function visibleSteps(editable: readonly CardT2Section[]): number[] {
  return CANONICAL_STEPS
    .filter((s) => (s.key === 'financial' ? editable.includes('financial')
      : s.key === 'personal' ? editable.includes('personal') : true))
    .map((s) => s.step);
}

/** Шаг, если он виден; иначе ближайший предыдущий видимый. */
export function nearestVisibleStep(step: number, visible: readonly number[]): number {
  const before = visible.filter((n) => n <= step);
  return before.length > 0 ? before[before.length - 1]! : visible[0]!;
}

interface UserNames { first_name?: string | null; last_name?: string | null }

/**
 * ФИО для тела создания и для поиска приказа о приёме — одна строка на оба.
 * Фамилия и имя — из формы, иначе из выбранной учётки; отчество — только из
 * формы (из учётки оно попадает в форму лишь через «Подтянуть данные»).
 */
export function creationNames(
  form: Pick<EmployeeForm, 'last_name' | 'first_name' | 'middle_name'>,
  selectedUser: UserNames | null | undefined,
): { last_name: string; first_name: string; middle_name: string } {
  return {
    last_name: form.last_name.trim() || (selectedUser?.last_name ?? '').trim(),
    first_name: form.first_name.trim() || (selectedUser?.first_name ?? '').trim(),
    middle_name: form.middle_name.trim(),
  };
}

/** Ошибки полей шага — готовые тексты. Ключи секций Т-2 — `"<секция>.<поле>"`. */
export function validateStep(
  step: number,
  form: EmployeeForm,
  t2Form: T2FormState,
  selectedUser: UserNames | null | undefined,
  t: Translate,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (step === 2) {
    const names = creationNames(form, selectedUser);
    if (!names.last_name) errors.last_name = t('hr.pages.employees.errors.lastNameRequired', 'Укажите фамилию');
    if (!names.first_name) errors.first_name = t('hr.pages.employees.wizard.errors.firstNameRequired', 'Укажите имя');
    if (!form.email.trim()) errors.email = t('hr.pages.employees.errors.emailRequired', 'Укажите email');
  } else if (step === 3) {
    if (form.department === 'none') errors.department = t('hr.pages.employees.errors.departmentRequired', 'Выберите отдел');
    if (form.position === 'none') errors.position = t('hr.pages.employees.errors.positionRequired', 'Выберите должность');
  } else if (step === 4) {
    if (!form.date_hired) errors.date_hired = t('hr.pages.employees.errors.hireDateRequired', 'Укажите дату приёма');
  } else if (step === 5) {
    for (const [key, i18nKey] of Object.entries(validateT2Money(t2Form, ['financial']))) {
      errors[key] = t(i18nKey, 'Введите число, например 450000 или 450000.50');
    }
  }
  return errors;
}

/* ---------- Черновик ---------- */

/** Поля-выборы хранят «не выбрано» как `'none'`, в черновике это `null`. */
const NONE_KEYS: readonly DraftFormKey[] = ['user', 'department', 'position'];

/** `data` черновика: поля белого списка и только редактируемые секции Т-2; пустое — `null`. */
export function draftData(
  form: EmployeeForm,
  t2Form: T2FormState,
  editable: readonly CardT2Section[],
): EmployeeDraftData {
  const out = {} as Record<DraftFormKey, string | null>;
  for (const key of EMPLOYEE_DRAFT_FORM_KEYS) {
    const value = form[key] ?? '';
    out[key] = value === '' || (NONE_KEYS.includes(key) && value === 'none') ? null : value;
  }
  const data: EmployeeDraftData = { form: out };
  const sections = T2_SECTIONS.filter((s) => editable.includes(s));
  if (sections.length > 0) {
    data.card_t2 = {};
    for (const section of sections) {
      data.card_t2[section] = Object.fromEntries(
        SECTION_FIELDS[section].map((f) => {
          const value = t2Form[section][f.name] ?? '';
          return [f.name, value === '' ? null : value];
        }),
      );
    }
  }
  return data;
}

/** Форма из черновика (поверх `blankForm()`). */
export function formFromDraft(data: EmployeeDraftData | null | undefined): EmployeeForm {
  const form = blankForm();
  const saved = data?.form;
  if (!saved) return form;
  for (const key of EMPLOYEE_DRAFT_FORM_KEYS) {
    const value = saved[key];
    if (typeof value === 'string' && value !== '') form[key] = value;
  }
  return form;
}

/** Т-2 из черновика: отсутствующие секции и поля — пустые. */
export function t2FromDraft(data: EmployeeDraftData | null | undefined): T2FormState {
  const out = emptyT2Form();
  for (const section of T2_SECTIONS) {
    const values = data?.card_t2?.[section];
    if (!values) continue;
    for (const f of SECTION_FIELDS[section]) {
      const value = values[f.name];
      if (typeof value === 'string') out[section][f.name] = value;
    }
  }
  return out;
}

/* ---------- Приказ о приёме ---------- */

/** Статус «уволен» — приказ о приёме не заводится. */
export function createsNoHireOrder(status: string): boolean {
  return STATUS_TO_BACKEND[status] === 'terminated';
}

const ALMATY = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric',
});

/** `дд.мм.гггг` календарной даты момента в `Asia/Almaty` (`PLATFORM_TIME_ZONE`),
 *  а не в зоне браузера: кадровик видит тот же день, что сервер. */
export function almatyDate(iso: string): string {
  const moment = new Date(iso);
  // Некорректный момент — пустая дата, а не RangeError из Intl.
  if (Number.isNaN(moment.getTime())) return '';
  const parts = ALMATY.formatToParts(moment);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')}.${part('month')}.${part('year')}`;
}

/** «Приказ № 12-к от 20.11.2026» (метка регистрации целиком) или
 *  «Приказ без номера от <дата создания>». */
export function hireOrderTitle(candidate: Pick<HireCandidate, 'registration' | 'created_at'>, t: Translate): string {
  if (candidate.registration?.label) {
    return t('hr.pages.employees.wizard.orderTitle.numbered', 'Приказ {{label}}', { label: candidate.registration.label });
  }
  return t('hr.pages.employees.wizard.orderTitle.unnumbered', 'Приказ без номера от {{date}}',
    { date: almatyDate(candidate.created_at) });
}
