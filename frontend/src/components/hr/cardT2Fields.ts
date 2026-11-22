/**
 * Спецификации полей Т-2 карточки сотрудника — ЕДИНЫЙ источник правды.
 *
 * Потребителей два: `CardT2SectionDialog` (посекционная правка с карточки
 * сотрудника) и `EmployeeFormDialog` (те же поля встроены в форму создания/
 * редактирования). Держать два списка полей нельзя: они разъедутся на первой
 * же правке, и одна из форм начнёт молча терять поле.
 *
 * Порядок секций в `T2_SECTIONS` совпадает с порядком полей
 * `EmployeeCardT2Patch` на бэкенде (financial, personal) — именно в нём
 * `employee_card_t2_service.upsert` применяет патч.
 *
 * Секции «СРО и охрана труда» (`certs`) больше нет: её колонки сняла
 * миграция hr/0016, узла прав у неё не было, и никому она не показывалась.
 * Допуски и сертификаты теперь — файлы личного дела (`pf_training`).
 */
import type { CardT2, CardT2Section } from '@/api/hr';

export type FieldKind = 'text' | 'money' | 'date' | 'select';

export interface FieldOption {
  value: string;
  labelKey: string;
  labelFallback: string;
}

export interface FieldSpec {
  name: string;
  kind: FieldKind;
  labelKey: string;
  labelFallback: string;
  /** Только у `select`: значения — коды бэкенда (`schemas.CardPersonal`). */
  options?: readonly FieldOption[];
}

const opt = (value: string, fallback: string): FieldOption => ({
  value, labelKey: `hr.pages.employees.options.${value}`, labelFallback: fallback,
});
const citizenshipOpt = (value: string, fallback: string): FieldOption => ({
  value, labelKey: `hr.pages.employees.options.citizenship_${value}`, labelFallback: fallback,
});

export const T2_SECTIONS: readonly CardT2Section[] = ['financial', 'personal'];

/**
 * Узел реестра прав, которым гейтится секция, — ДОСЛОВНО
 * `backend/apps/hr/legacy_roles.py::KEY_TO_NODE` (`hr.card.financial.*` →
 * `hr.employees.salary`, `hr.card.personal.*` → `hr.employees.passport`);
 * `view`/`edit` на нём — то, что проверяет
 * `employee_card_t2_service._SECTIONS` на бэкенде. Задача 10 блока I: форма
 * и карточка спрашивают `usePermissions().can(node, flag)` напрямую, а не
 * старый строковый ключ через `useHRLevel().hasPerm`.
 *
 */
export const SECTION_NODE: Partial<Record<CardT2Section, string>> = {
  financial: 'hr.employees.salary',
  personal: 'hr.employees.passport',
};

export const SECTION_FIELDS: Record<CardT2Section, FieldSpec[]> = {
  financial: [
    { name: 'salary', kind: 'money', labelKey: 'hr.pages.employees.fields.salary', labelFallback: 'Оклад' },
    { name: 'bonus', kind: 'money', labelKey: 'hr.pages.employees.fields.bonus', labelFallback: 'Премия' },
    { name: 'bank_account', kind: 'text', labelKey: 'hr.pages.employees.fields.bankAccount', labelFallback: 'Банковский счёт' },
  ],
  personal: [
    { name: 'passport_data', kind: 'text', labelKey: 'hr.pages.employees.fields.passportData', labelFallback: 'Паспортные данные' },
    { name: 'inn', kind: 'text', labelKey: 'hr.pages.employees.fields.inn', labelFallback: 'ИИН/ИНН' },
    { name: 'birth_date', kind: 'date', labelKey: 'hr.pages.employees.fields.birthDate', labelFallback: 'Дата рождения' },
    { name: 'birth_place', kind: 'text', labelKey: 'hr.pages.employees.fields.birthPlace', labelFallback: 'Место рождения' },
    { name: 'citizenship', kind: 'text', labelKey: 'hr.pages.employees.fields.citizenship', labelFallback: 'Гражданство' },
    // Вид гражданства (миграция hr/0041): по нему личное дело подбирает
    // документы иностранца. Ключи вариантов — свои: `stateless`/`kandas` уже
    // заняты видами удостоверения ниже.
    {
      name: 'citizenship_kind', kind: 'select', labelKey: 'hr.pages.employees.fields.citizenshipKind', labelFallback: 'Вид гражданства',
      options: [
        citizenshipOpt('kz', 'Гражданин РК'), citizenshipOpt('foreign', 'Иностранный гражданин'),
        citizenshipOpt('stateless', 'Лицо без гражданства'), citizenshipOpt('kandas', 'Кандас'),
      ],
    },
    // Анкета личной карточки Т-2 (личное дело, этап 2; миграция hr/0040).
    {
      name: 'gender', kind: 'select', labelKey: 'hr.pages.employees.fields.gender', labelFallback: 'Пол',
      options: [opt('male', 'Мужской'), opt('female', 'Женский')],
    },
    {
      name: 'marital_status', kind: 'select', labelKey: 'hr.pages.employees.fields.maritalStatus', labelFallback: 'Семейное положение',
      options: [
        opt('single', 'Не состоит в браке'), opt('married', 'Состоит в браке'),
        opt('divorced', 'Разведён(а)'), opt('widowed', 'Вдовец (вдова)'),
      ],
    },
    { name: 'registration_address', kind: 'text', labelKey: 'hr.pages.employees.fields.registrationAddress', labelFallback: 'Адрес регистрации' },
    { name: 'residence_address', kind: 'text', labelKey: 'hr.pages.employees.fields.residenceAddress', labelFallback: 'Адрес проживания' },
    // Удостоверение — реквизитами, копию хранить нельзя (п. 10 ст. 7 Закона о ПД).
    {
      name: 'id_doc_kind', kind: 'select', labelKey: 'hr.pages.employees.fields.idDocKind', labelFallback: 'Документ, удостоверяющий личность',
      options: [
        opt('id_card', 'Удостоверение личности РК'), opt('passport', 'Паспорт РК'),
        opt('residence_permit', 'Вид на жительство'), opt('stateless', 'Удостоверение лица без гражданства'),
        opt('kandas', 'Удостоверение кандаса'), opt('foreign_passport', 'Паспорт иностранного гражданина'),
        opt('refugee', 'Удостоверение беженца'),
      ],
    },
    { name: 'id_doc_number', kind: 'text', labelKey: 'hr.pages.employees.fields.idDocNumber', labelFallback: 'Номер документа' },
    { name: 'id_doc_issued_by', kind: 'text', labelKey: 'hr.pages.employees.fields.idDocIssuedBy', labelFallback: 'Кем выдан' },
    { name: 'id_doc_issued_at', kind: 'date', labelKey: 'hr.pages.employees.fields.idDocIssuedAt', labelFallback: 'Дата выдачи' },
    { name: 'id_doc_valid_to', kind: 'date', labelKey: 'hr.pages.employees.fields.idDocValidTo', labelFallback: 'Действителен до' },
  ],
};

export const SECTION_TITLE: Record<CardT2Section, { key: string; fallback: string }> = {
  financial: { key: 'hr.pages.employees.sections.financial', fallback: 'Финансовые данные (конфиденциально)' },
  personal: { key: 'hr.pages.employees.sections.personal', fallback: 'Личные данные' },
};

/** Подпись значения для показа: у `select` — название варианта, иначе как есть. */
export function fieldValueLabel(
  t: (key: string, fallback: string) => string,
  field: FieldSpec,
  value: string | null | undefined,
): string | null {
  if (value == null || value === '') return null;
  if (field.kind !== 'select') return value;
  const option = field.options?.find((o) => o.value === value);
  return option ? t(option.labelKey, option.labelFallback) : value;
}

/** Деньги: бэкенд делает Decimal(str(v)) и отвечает 422 на мусор. */
export const MONEY_RE = /^\d+([.,]\d{1,2})?$/;

/** Состояние формы Т-2: все поля всех секций как строки (пустая = «нет значения»). */
export type T2FormState = Record<CardT2Section, Record<string, string>>;

export function emptyT2Form(): T2FormState {
  const out = {} as T2FormState;
  for (const section of T2_SECTIONS) {
    out[section] = Object.fromEntries(SECTION_FIELDS[section].map((f) => [f.name, '']));
  }
  return out;
}

/**
 * Раскладывает ответ `GET /card/t2` в состояние формы.
 *
 * Секции, отсутствующей в ответе (нет права view), в форме соответствуют
 * пустые поля — и она не должна попасть в payload: этим занимается
 * `buildCardT2Payload`, которому вызывающий передаёт список разрешённых
 * секций.
 */
export function t2FormFromServer(data: CardT2 | undefined): T2FormState {
  const out = emptyT2Form();
  if (!data) return out;
  for (const section of T2_SECTIONS) {
    const values = data[section] as Record<string, string | null> | undefined;
    if (!values) continue;
    for (const f of SECTION_FIELDS[section]) {
      out[section][f.name] = values[f.name] ?? '';
    }
  }
  return out;
}

export function isT2SectionDirty(
  form: T2FormState,
  initial: T2FormState,
  section: CardT2Section,
): boolean {
  return SECTION_FIELDS[section].some(
    (f) => (form[section][f.name] ?? '') !== (initial[section][f.name] ?? ''),
  );
}

/**
 * Собирает блок `card_t2` тела запроса.
 *
 * Отправляются ТОЛЬКО изменённые секции из числа разрешённых. Отправлять всё
 * подряд нельзя: открыть модалку и нажать «Сохранить» означало бы переписать
 * Т-2 тем, что успело подгрузиться (или не подгрузилось).
 *
 * `undefined` вместо пустого объекта — чтобы вызывающий просто не клал ключ в
 * тело запроса.
 */
export function buildCardT2Payload(
  form: T2FormState,
  initial: T2FormState,
  sections: CardT2Section[],
): Record<string, Record<string, string | null>> | undefined {
  const out: Record<string, Record<string, string | null>> = {};
  for (const section of sections) {
    if (!isT2SectionDirty(form, initial, section)) continue;
    out[section] = Object.fromEntries(
      SECTION_FIELDS[section].map((f) => {
        const raw = (form[section][f.name] ?? '').trim();
        if (raw === '') return [f.name, null];
        return [f.name, f.kind === 'money' ? raw.replace(',', '.') : raw];
      }),
    );
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Ключи результата — `"<section>.<field>"`, чтобы форма могла подсветить поле.
 * Значения — i18n-КЛЮЧ (`hr.pages.employees.cardT2.badNumber`), а не готовое
 * сообщение: модуль обязан оставаться чистым (без `t()`), поэтому перевод —
 * забота вызывающего (`EmployeeFormDialog`), у которого есть `useTranslation`.
 * Тот же ключ используется в `CardT2SectionDialog` — один текст в обоих
 * местах на обоих языках, а не осиротевший русский на одной из форм.
 */
export function validateT2Money(
  form: T2FormState,
  sections: CardT2Section[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const section of sections) {
    for (const f of SECTION_FIELDS[section]) {
      if (f.kind !== 'money') continue;
      const raw = (form[section][f.name] ?? '').trim();
      if (raw === '') continue;
      if (!MONEY_RE.test(raw)) {
        errors[`${section}.${f.name}`] = 'hr.pages.employees.cardT2.badNumber';
      }
    }
  }
  return errors;
}
