import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, Building2, Check, ChevronDown, ChevronsUpDown, IdCard, Lock, Plus, Share2, Sparkles, UserPlus } from 'lucide-react';
import {
  createDepartment,
  createEmployeeUser,
  createEmployeeWithCard,
  createPosition,
  deleteEmployeeDraft,
  fetchCardT2,
  fetchDepartments,
  fetchEmployeeUsers,
  fetchPositions,
  fetchUserPrefill,
  updateEmployeeWithCard,
  type CardT2Section,
} from '@/api/hr';
import { PrerequisiteNotice } from '@/components/common/PrerequisiteNotice';
import { DateInput } from '@/components/ui/date-input';
import { HR_LIMITS } from '@/lib/fieldLimits';
import { datesOutOfOrder } from '@/lib/validation';
import { Button } from '@/components/ui/button';
import { explainedDetail } from '@/lib/apiError';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { PhoneInput } from '@/components/ui/phone-input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { cn } from '@/lib/utils';
import { withSuggestedEmail } from '@/lib/translit';
import { usePermissions } from '@/hooks/usePermissions';
import { Employee, relationId } from '@/components/hr/employeeCommon';
import {
  SECTION_FIELDS, SECTION_NODE, SECTION_TITLE, T2_SECTIONS,
  buildCardT2Payload, emptyT2Form, isT2SectionDirty, t2FormFromServer, validateT2Money,
  type T2FormState,
} from '@/components/hr/cardT2Fields';
import { ShareEmployeeDialog } from '@/components/hr/ShareEmployeeDialog';
import { T2FieldInput } from '@/components/hr/T2FieldInput';
import EmployeeMatchNotice from '@/components/hr/EmployeeMatchNotice';
import EmployeePrefillDialog from '@/components/hr/EmployeePrefillDialog';
import NewAccountCredentials from '@/components/hr/NewAccountCredentials';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Label } from '@/components/ui/label';
import { EMPLOYEE_DRAFT_FORM_KEYS, type EmployeeCreateResult, type HireOrderResult } from '@/types/hr';
import { WizardProgress } from '@/components/hr/employeeWizard/WizardProgress';
import {
  HireOrderChoice, type HireChoice, type HireOrderState,
} from '@/components/hr/employeeWizard/HireOrderChoice';
import {
  CANONICAL_STEPS, REVIEW_STEP, STATUS_TO_BACKEND, blankForm, createsNoHireOrder, creationNames, draftData,
  editableT2Sections, formFromDraft, nearestVisibleStep, t2FromDraft, validateStep, visibleSteps,
  type EmployeeForm, type Translate,
} from '@/components/hr/employeeWizard/steps';
import {
  DRAFT_QUERY_KEY, useEmployeeDraft, type DraftSession,
} from '@/components/hr/employeeWizard/useEmployeeDraft';

/**
 * Кнопка «Создать …» в комбобоксе — СРАЗУ под строкой поиска.
 *
 * Намеренно НЕ `CommandItem`: cmdk фильтрует элементы по введённому тексту, и
 * пункт создания исчезал бы ровно тогда, когда он нужен больше всего — когда
 * искомого в списке нет. Обычная кнопка вне `CommandList` не фильтруется и
 * остаётся на месте при любом запросе.
 */
const ComboboxCreateAction = ({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof Plus;
  label: string;
  onClick: () => void;
}) => (
  <div className="border-b p-1">
    <button
      type="button"
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm font-medium text-primary outline-none hover:bg-accent focus-visible:bg-accent"
    >
      <Icon className="h-4 w-4" />
      {label}
    </button>
  </div>
);

/**
 * Логин, который выведет бэкенд из email.
 *
 * Зеркало `apps.users.interface._derive_username`: локальная часть адреса,
 * очищенная до alnum/`.`/`_`/`-` и обрезанная до 32 символов. Нужен только для
 * подсказки в форме — авторитетно логин всё равно считает сервер. Если правило
 * там изменится, здесь разъедется лишь подпись под полем, не поведение.
 */
const derivedUsername = (email: string): string => {
  const local = (email.split('@', 1)[0] || '').trim();
  const cleaned = [...local].filter((c) => /[a-zA-Z0-9._-]/.test(c)).join('').slice(0, 32);
  return cleaned || (email.trim() ? 'user' : '');
};

/**
 * Поля идентичности — те, что принадлежат владельцу аккаунта, а не кадрам,
 * и потому уходят ему на подтверждение (apps/hr/services/identity_fields.py).
 */
const IDENTITY_FIELD_LABELS: Record<string, string> = {
  first_name: 'имя',
  last_name: 'фамилия',
  middle_name: 'отчество',
  phone: 'телефон',
  bio: 'о себе',
  avatar_url: 'фото',
};

/** Чистая форма нового пользователя. Отдельной функцией, а не константой:
 *  объект мутабельный, общий экземпляр протёк бы между открытиями диалога.
 *
 *  Поля пароля здесь нет: его генерирует бэкенд и возвращает ОДИН раз в
 *  ответе на создание (см. `createEmployeeUser`). Так секрет не проходит
 *  через форму, а «первый вход заканчивается сменой» остаётся гарантией
 *  сервера, а не обещанием клиента. */
const blankNewUser = () => ({
  first_name: '', last_name: '', patronymic: '', email: '',
});

// Статусы для бэкенда и пустая форма — в `employeeWizard/steps.ts` (общие с мастером).

/** Данные для новой карточки — например, принятого кандидата (рекрутинг). */
export interface EmployeePrefill {
  last_name?: string;
  first_name?: string;
  middle_name?: string;
  email?: string;
  phone?: string;
  department_id?: number | null;
  position_id?: number | null;
  hire_date?: string | null;
}

interface Props {
  open: boolean;
  /** null — режим создания. */
  employee: Employee | null;
  onOpenChange: (open: boolean) => void;
  /** Только в режиме создания: чем заполнить форму. */
  prefill?: EmployeePrefill | null;
  /** Только в режиме создания: карточка заведена (связать её с кандидатом). */
  onCreated?: (employee: { id: number }) => void;
  /**
   * Только в режиме создания: сессия черновика (её читает `HREmployees`).
   * Читается один раз на открытие. Нет пропа — черновик не ведётся вовсе
   * (рекрутинг с `prefill`, любой другой вызов диалога).
   */
  draft?: DraftSession;
}

/** Отказы сервера по выбранному приказу о приёме (спека волны 3 §2.6 п.6). */
const HIRE_ORDER_REFUSALS = new Set(['hire_order_unavailable', 'hire_order_mismatch', 'hire_order_forbidden']);

/** Отпечаток данных черновика: поля белого списка и Т-2 целиком (права на
 *  секции в него не входят — их загрузка не правка). */
const draftFingerprint = (form: EmployeeForm, t2: T2FormState) =>
  JSON.stringify([EMPLOYEE_DRAFT_FORM_KEYS.map((key) => form[key]), t2]);

const formFromPrefill = (prefill: EmployeePrefill | null | undefined) => (prefill ? {
  last_name: prefill.last_name ?? '',
  first_name: prefill.first_name ?? '',
  middle_name: prefill.middle_name ?? '',
  email: prefill.email ?? '',
  phone: prefill.phone ?? '',
  department: prefill.department_id ? String(prefill.department_id) : 'none',
  position: prefill.position_id ? String(prefill.position_id) : 'none',
  date_hired: prefill.hire_date ?? '',
} : {});

export function EmployeeFormDialog({ open, employee, onOpenChange, prefill, onCreated, draft }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const editing = employee;

  // Права — по узлам реестра функций через `usePermissions` (задача 10
  // блока I), теми же узлами и признаками, что проверяет бэкенд на ручках
  // сотрудника (`backend/apps/hr/legacy_roles.py::KEY_TO_NODE`):
  // правка карточки — `hr.employees: edit`, создание — `hr.employees:
  // create`, перевод/увольнение/смена должности — ОТДЕЛЬНЫЙ под-узел
  // `hr.employees.transfer` (фикс-раунд 1 задачи 9: у middle на нём явный
  // запрет, иначе он переводил бы той же кнопкой, что и правил), выбор
  // учётной записи — `hr.accounts: view` (USERS_LIST), заведение новой —
  // `hr.accounts: create` (USERS_MANAGE).
  const permissions = usePermissions();
  const canWriteBasic = permissions.can('hr.employees', 'edit');
  const canCreateEmployee = permissions.can('hr.employees', 'create');
  const canTransferEmployee = permissions.can('hr.employees.transfer', 'edit');
  const canListUserOptions = permissions.can('hr.accounts', 'view');
  const canManageUserOptions = permissions.can('hr.accounts', 'create');
  // Мастер создания без права создания шагов не показывает и ничего не
  // запрашивает (спека волны 3 §2.5 п.10): запросы выключаются `enabled`,
  // а не условным вызовом хуков.
  const fetchAllowed = open && (Boolean(employee) || canCreateEmployee);

  // Запросы включаются только когда диалог открыт, чтобы не дёргать API на
  // каждом рендере страницы-списка.
  const { data: departments } = useQuery({
    queryKey: ['hr-departments'],
    queryFn: fetchDepartments,
    enabled: fetchAllowed,
  });

  const { data: positions } = useQuery({
    queryKey: ['hr-positions'],
    queryFn: fetchPositions,
    enabled: fetchAllowed,
  });

  const { data: users } = useQuery({
    queryKey: ['hr-employee-users'],
    queryFn: () => fetchEmployeeUsers(),
    enabled: fetchAllowed && canListUserOptions,
  });

  const [form, setForm] = useState(blankForm());
  // Форма, какой её заполнили из карточки при открытии на редактирование —
  // эталон для сборки PATCH (T10-A финальной волны блока I): отдел,
  // должность, статус и дата увольнения уходят, только если их поменяли.
  const initialFormRef = useRef<ReturnType<typeof blankForm> | null>(null);
  const [prefillOpen, setPrefillOpen] = useState(false);

  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [t2Form, setT2Form] = useState<T2FormState>(emptyT2Form);
  const [t2Initial, setT2Initial] = useState<T2FormState>(emptyT2Form);
  const [t2Errors, setT2Errors] = useState<Record<string, string>>({});
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [shareOpen, setShareOpen] = useState(false);

  // ─── Мастер создания (волна 3, п.16) ───────────────────────────────────
  // Шаг — канонический номер 1…7 (`steps.ts`); видимый номер считает
  // `WizardProgress`. Сессия черновика читается один раз на открытие.
  const [step, setStep] = useState(1);
  const [furthest, setFurthest] = useState(1);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Ждём `settle()` перед созданием или удалением черновика.
  const [settling, setSettling] = useState(false);
  const [sessionKind, setSessionKind] = useState<'ready' | 'unavailable' | 'none'>('none');
  const sessionKindRef = useRef<'ready' | 'unavailable' | 'none'>('none');
  // Приказ о приёме (волна 3, п.17): готовность блока шага «Проверка» и
  // значение `hire_order` тела; отказ сервера по выбранному приказу.
  const [hireState, setHireState] = useState<HireOrderState>({ ready: false, body: null });
  const [hireError, setHireError] = useState<string | null>(null);
  const [hireReset, setHireReset] = useState(0);
  const hireBodyRef = useRef<HireChoice | null>(null);
  hireBodyRef.current = hireState.body;
  const canViewOrders = permissions.can('hr.orders', 'view');
  // Создание прошло: закрытие идёт мимо сохранения черновика.
  const createdRef = useRef(false);
  // Отпечаток формы для автосохранения: правкой считается только изменение
  // после того, как форма засеяна на открытии.
  const baselineRef = useRef<string | null>(null);
  const pendingBaselineRef = useRef<string | null>(null);
  const formRef = useRef(form);
  formRef.current = form;
  const tr: Translate = useCallback(
    (key, defaultValue, values) => String(t(key, { defaultValue, ...(values ?? {}) })),
    [t],
  );
  const wizardSections = editableT2Sections(permissions);
  const wizardSteps = visibleSteps(wizardSections);
  const currentStep = nearestVisibleStep(step, wizardSteps);
  const wizardSectionsRef = useRef(wizardSections);
  wizardSectionsRef.current = wizardSections;
  const currentStepRef = useRef(currentStep);
  currentStepRef.current = currentStep;
  const draftWriter = useEmployeeDraft({
    session: employee ? undefined : draft,
    open: open && !employee,
    snapshot: () => ({
      step: currentStepRef.current,
      data: draftData(formRef.current, t2FormRef.current, wizardSectionsRef.current),
    }),
  });

  // Последние значения t2Form/t2Initial без попадания в зависимости эффекта
  // ниже — иначе setT2Form/setT2Initial внутри самого эффекта переисполняли
  // бы его на каждый повторный «чистый» посев (новая ссылка объекта от
  // t2FormFromServer при том же cardT2) и зациклили бы рендер.
  const t2FormRef = useRef(t2Form);
  const t2InitialRef = useRef(t2Initial);
  t2FormRef.current = t2Form;
  t2InitialRef.current = t2Initial;

  /** Секции, которые вообще показываем: нужен view на узле секции
   *  (`SECTION_NODE`; у секции без узла прав нет — она не показывается). */
  const sectionAllows = useCallback(
    (section: CardT2Section, flag: 'view' | 'edit'): boolean => {
      const node = SECTION_NODE[section];
      return node !== undefined && permissions.can(node, flag);
    },
    [permissions],
  );
  const visibleSections = useMemo(
    () => T2_SECTIONS.filter((s) => sectionAllows(s, 'view')),
    [sectionAllows],
  );

  const { data: cardT2 } = useQuery({
    queryKey: ['hr-card-t2', employee?.id],
    queryFn: () => fetchCardT2(employee!.id),
    enabled: open && !!employee && visibleSections.length > 0,
  });

  /** Пока идёт (или упал) запрос текущих значений редактируемого сотрудника,
   *  секция рисуется пустой — но пустая НЕ значит «нет данных»: это может
   *  значить «ещё не загрузились». Создание не ждёт ничего (нечего грузить). */
  const t2Loaded = !employee || cardT2 !== undefined;

  /** Секции, которые уходят в payload: нужен и view, и edit, И текущие
   *  значения уже должны были загрузиться. Секцию с одним лишь edit мы не
   *  показываем — форма не знала бы текущих значений и сохранение затёрло бы
   *  их null-ами; то же самое верно, если view есть, но GET ещё не
   *  отработал (или упал) — иначе пользователь печатал бы поверх пустого
   *  снимка и стёр бы то, чего не видел. */
  const editableSections = useMemo(
    () => (t2Loaded ? visibleSections.filter((s) => sectionAllows(s, 'edit')) : []),
    [visibleSections, sectionAllows, t2Loaded],
  );

  // Заполняем секции при открытии — и повторно, если пришли более свежие
  // данные, НО ТОЛЬКО пока форма чистая (пользователь ничего не тронул).
  //
  // Раньше (round 1) эффект сеял РОВНО ОДИН РАЗ на пару (open, employee.id) —
  // это защищало от позднего fetch/инвалидации, перезатирающих набранное
  // посреди печати, но переборщило: после сохранения `onSuccess` инвалидирует
  // `hr-card-t2`, react-query отдаёт на следующий mount старый кэш и
  // рефетчит в фоне — если пользователь переоткрыл тот же диалог до того, как
  // рефетч долетел, форма сеялась устаревшими (досохраненными) значениями и
  // больше НИКОГДА не обновлялась в рамках этой сессии диалога, даже когда
  // свежие данные приходили следом.
  //
  // Различаем два случая по фактической «грязности» формы: если пользователь
  // ничего не менял (форма == t2Initial по всем секциям), более свежий
  // cardT2 можно и нужно принять; если хоть одна секция дирти — не трогаем
  // ничего, ждём следующего изменения cardT2 или закрытия диалога (это и есть
  // защита round-1 от перезатирания набранного).
  //
  // round 3: компонент не размонтируется между открытиями (HREmployees
  // держит его смонтированным постоянно), поэтому t2Form переживает закрытие
  // диалога. Раньше первый посев ПРИ ХОЛОДНОМ КЭШЕ (cardT2 === undefined) не
  // трогал t2Form вообще (`return` до setT2Form) — и пока GET не долетел, на
  // экране оставались значения ПРЕДЫДУЩЕГО открытого сотрудника: правильный
  // заголовок, чужие оклад/паспорт/ИИН. Секцию нельзя было отправить
  // (editableSections пуст, пока t2Loaded === false), но показывать её было
  // нельзя тем более — это чужие конфиденциальные данные под чужим именем.
  // Теперь при первом посеве этого открытия, если данные ещё не готовы, сеем
  // пустую форму сразу — и НЕ трогаем t2SeedKeyRef, чтобы эффект посчитал
  // следующий свой запуск (когда придёт cardT2) тем же «первым посевом» и
  // выполнил уже авторитетный посев данными сервера.
  const t2SeedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      t2SeedKeyRef.current = null;
      return;
    }
    const seedKey = String(employee?.id ?? 'new');
    const firstSeedForThisOpen = t2SeedKeyRef.current !== seedKey;
    if (!firstSeedForThisOpen) {
      // Читаем через ref, а не из замыкания/зависимостей — иначе setT2Form
      // ниже сам вызвал бы этот эффект по кругу (см. комментарий у объявления
      // t2FormRef).
      const clean = T2_SECTIONS.every(
        (s) => !isT2SectionDirty(t2FormRef.current, t2InitialRef.current, s),
      );
      if (!clean) return; // пользователь печатает — не перезатираем
    }
    const dataReady = !(employee && visibleSections.length > 0 && cardT2 === undefined);
    if (firstSeedForThisOpen && !dataReady) {
      // Холодный кэш: сеем пустую форму вместо того, что осталось от
      // предыдущего сотрудника, и ждём следующего запуска эффекта (придёт
      // cardT2 — сработает ветка ниже). t2SeedKeyRef НЕ обновляем.
      setT2Form(emptyT2Form());
      setT2Initial(emptyT2Form());
      setT2Errors({});
      setOpenSections({});
      return;
    }
    if (!dataReady) return; // ждём GET
    const next = employee ? t2FormFromServer(cardT2) : emptyT2Form();
    setT2Form(next);
    setT2Initial(next);
    if (firstSeedForThisOpen) {
      // Ошибки/раскрытые секции сбрасываем только на первый посев этого
      // открытия — повторный «тихий» посев свежими данными по чистой форме
      // не должен сворачивать секцию, которую пользователь как раз открыл
      // посмотреть.
      setT2Errors({});
      setOpenSections({});
    }
    t2SeedKeyRef.current = seedKey;
    // t2Form/t2Initial намеренно не в зависимостях — читаем их через ref
    // (см. выше), поэтому lint не требует их сюда (ref-чтения исключены из
    // exhaustive-deps): включи мы их напрямую, setT2Form/setT2Initial из
    // этого же эффекта зациклили бы его повторный запуск на каждый чистый
    // посев.
  }, [open, employee, cardT2, visibleSections.length]);

  // Заполнение формы переезжает из startCreate/startEdit в эффект — раньше
  // страница заполняла состояние в момент нажатия кнопки, теперь компонент
  // реагирует на props.
  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setFieldErrors({});
    if (!employee) {
      initialFormRef.current = null;
      // Черновик — снимок на момент открытия; новый проп `draft` у открытого
      // мастера ничего не меняет до закрытия.
      sessionKindRef.current = draft?.kind ?? 'none';
      setSessionKind(sessionKindRef.current);
      const saved = draft?.kind === 'ready' ? draft.initial : null;
      const nextForm: EmployeeForm = saved
        ? formFromDraft(saved.data)
        : { ...blankForm(), ...formFromPrefill(prefill) };
      const nextT2 = t2FromDraft(saved?.data);
      setForm(nextForm);
      // Эталон Т-2 при создании — пустой: в тело уходят заполненные секции,
      // а посев секций не затрёт восстановленные из черновика значения.
      setT2Form(nextT2);
      setT2Initial(emptyT2Form());
      const startStep = saved && saved.step >= 1 && saved.step <= REVIEW_STEP ? saved.step : 1;
      setStep(startStep);
      setFurthest(startStep);
      setConfirmDiscard(false);
      // Итог прошлой попытки связи с приказом не переживает закрытие: мастер,
      // открытый «Продолжить» сразу на «Проверке», минует goToStep.
      setHireError(null);
      setHireState({ ready: false, body: null });
      createdRef.current = false;
      baselineRef.current = null;
      pendingBaselineRef.current = draftFingerprint(nextForm, nextT2);
      return;
    }
    // Backend EmployeeOut использует user_id / вложенные position+department /
    // hire_date / termination_date; старые эндпойнты — user / date_hired /
    // date_dismissed. Читаем обе формы.
    const userId = employee.user_id ?? (typeof employee.user === 'number' ? employee.user : null);
    const positionId = employee.position_id ?? relationId(employee.position);
    const departmentId = employee.department_id ?? relationId(employee.department);
    const filled = {
      ...blankForm(),
      user: userId ? String(userId) : 'none',
      position: positionId ? String(positionId) : 'none',
      department: departmentId ? String(departmentId) : 'none',
      phone: employee.phone || '',
      date_hired: employee.hire_date || employee.date_hired || '',
      date_dismissed: employee.termination_date || employee.date_dismissed || '',
      status: employee.status || 'active',
      notes: employee.bio || employee.notes || '',
      last_name: employee.last_name || '',
      first_name: employee.first_name || '',
      middle_name: employee.middle_name || '',
      email: employee.email || '',
      avatar_url: employee.avatar_url || '',
      personnel_number: employee.personnel_number || '',
    };
    initialFormRef.current = filled;
    setForm(filled);
  }, [open, employee]); // eslint-disable-line react-hooks/exhaustive-deps -- prefill и draft читаются при открытии

  // Автосохранение: любая правка формы или Т-2 после посева — `markDirty`.
  useEffect(() => {
    if (!open || employee) return;
    const fp = draftFingerprint(form, t2Form);
    if (pendingBaselineRef.current !== null) {
      // Посев открытия ещё не применился — ждём его, не считая правкой.
      if (fp !== pendingBaselineRef.current) return;
      pendingBaselineRef.current = null;
      baselineRef.current = fp;
      return;
    }
    if (fp === baselineRef.current) return;
    baselineRef.current = fp;
    draftWriter.markDirty();
  }, [open, employee, form, t2Form]); // eslint-disable-line react-hooks/exhaustive-deps -- markDirty стабилен

  const saveMutation = useMutation({
    // `hireOrder` — выбор шага «Проверка», снятый в момент нажатия «Создать»
    // (`handleCreate`); правка его не передаёт.
    mutationFn: async (hireOrder: HireChoice | void) => {
      const backendStatus = STATUS_TO_BACKEND[form.status] || 'active';
      const cardT2 = buildCardT2Payload(t2Form, t2Initial, editableSections);

      if (editing) {
        // EmployeeUpdate — every field optional. Only send what changed.
        // Отдел, должность, статус и дата увольнения — только если их
        // поменяли (T10-A финальной волны блока I): бэкенд
        // (apps/hr/views.py::_update_employee) требует права перевода при
        // ЛЮБОМ присланном department_id/position_id/termination_date и
        // статусе «уволен/приостановлен», и middle, сохранивший карточку с
        // нетронутыми полями, получал бы 403 за то, чего не менял.
        const initial = initialFormRef.current;
        const changed = (key: 'status' | 'position' | 'department' | 'date_dismissed' | 'personnel_number') =>
          !initial || form[key] !== initial[key];
        const patch: Record<string, unknown> = {
          phone: form.phone || undefined,
          bio: form.notes || undefined,
          first_name: form.first_name || undefined,
          last_name: form.last_name || undefined,
          middle_name: form.middle_name || undefined,
          email: form.email || undefined,
          avatar_url: form.avatar_url || undefined,
        };
        if (changed('status')) patch.status = backendStatus;
        if (changed('position') && form.position !== 'none') patch.position_id = Number(form.position);
        if (changed('department') && form.department !== 'none') patch.department_id = Number(form.department);
        if (changed('date_dismissed') && form.date_dismissed) patch.termination_date = form.date_dismissed;
        // Пустая строка — «снять номер» (сервер хранит незаданный как NULL).
        if (changed('personnel_number')) patch.personnel_number = form.personnel_number.trim();
        if (cardT2) patch.card_t2 = cardT2;
        // card_t2 может нести зарплату/паспорт/ИИН — в консоль их не пишем,
        // только какие секции ушли (см. заголовок «Финансовые данные
        // (конфиденциально)» — печатать её содержимое противоречило бы этому).
        // eslint-disable-next-line no-console
        console.debug(
          '[hr.employees] update payload',
          editing.id,
          cardT2 ? { ...patch, card_t2: Object.keys(cardT2) } : patch,
        );
        return updateEmployeeWithCard(editing.id, patch);
      }

      // EmployeeCreate — first_name / last_name / email / department_id /
      // position_id / hire_date обязательны на бэкенде. Значения берутся из
      // формы: их туда либо ввели руками, либо перенесли из источника
      // (учётка, коллега, почтовый ящик) — форме незачем знать, откуда.
      const selected = users?.find((u) => String(u.id) === form.user);
      // ФИО — одна строка на тело и поиск приказа о приёме (обрезанные по
      // краям; имя на шаге 2 обязательно, «Unknown» — только запасной путь).
      const names = creationNames(form, selected);

      const payload: Record<string, unknown> = {
        first_name: names.first_name || 'Unknown',
        last_name: names.last_name,
        middle_name: names.middle_name || undefined,
        email: form.email || selected?.email,
        phone: form.phone || undefined,
        avatar_url: form.avatar_url || undefined,
        department_id: Number(form.department),
        position_id: Number(form.position),
        hire_date: form.date_hired,
        status: backendStatus,
        bio: form.notes || undefined,
        personnel_number: form.personnel_number.trim() || undefined,
      };
      // Учётка необязательна: карточку заводят и на человека, которого в
      // платформе ещё нет, — привязать её можно позже.
      if (selected) payload.user_id = selected.id;
      if (cardT2) payload.card_t2 = cardT2;
      // Черновик удаляется вместе с успешной карточкой, в той же транзакции
      // сервера. Тело создания в консоль не печатается (персональные данные).
      if (sessionKindRef.current === 'ready') payload.discard_draft = true;
      // Связать с заведённым приказом о приёме или создать новый (шаг «Проверка»).
      // Значение снято до ожидания черновика: перезапрос списка за это время
      // не подменит выбранную связь на «создать новый» (второй приказ).
      if (!hireOrder) throw new Error('hire_order_not_chosen');
      payload.hire_order = hireOrder;
      return createEmployeeWithCard(payload);
    },
    onSuccess: (saved) => {
      // Правка идентичности (имя, телефон, био, аватар) у сотрудника со
      // связанным аккаунтом не применяется сразу: она уходит заявкой владельцу
      // и попадёт в карточку только после подтверждения. Без этого сообщения
      // форма просто закрывается, значение остаётся прежним и ошибки нет —
      // то есть выглядит, будто правка не сохранилась.
      const identityRequest = (saved as
        { identity_request?: { fields?: { field: string }[] } } | undefined)?.identity_request;
      if (identityRequest) {
        // Перечисляем ИМЕННО те поля, что ушли на подтверждение: в одной форме
        // рядом лежат и кадровые поля (они применились сразу), и поля
        // идентичности, и без списка непонятно, что именно не изменилось.
        const fields = (identityRequest.fields ?? [])
          .map((row) => IDENTITY_FIELD_LABELS[row.field] ?? row.field)
          .join(', ');
        toast.info(
          t('hr.pages.employees.identityRequestCreated',
            'Отправлено на подтверждение владельцу учётной записи: {{fields}}. '
            + 'В карточке значения появятся после того, как он подтвердит правку.',
            { fields }),
          { duration: 10000 },
        );
      }
      queryClient.invalidateQueries({ queryKey: ['hr-employees'] });
      queryClient.invalidateQueries({ queryKey: ['hr-employee-users'] });
      if (editing) queryClient.invalidateQueries({ queryKey: ['hr-card-t2', editing.id] });
      if (!editing) {
        // Закрытие после успеха — мимо сохранения черновика.
        createdRef.current = true;
        hireOrderToast((saved as EmployeeCreateResult | undefined)?.hire_order);
        if (sessionKindRef.current === 'ready') {
          // Черновик удалён в транзакции создания (`discard_draft`): плашка
          // списка гаснет сразу, не дожидаясь перечитывания.
          queryClient.setQueryData(DRAFT_QUERY_KEY, { draft: null });
          queryClient.invalidateQueries({ queryKey: DRAFT_QUERY_KEY });
        }
      }
      const createdId = (saved as { id?: number } | undefined)?.id;
      if (!editing && onCreated && createdId) onCreated({ id: createdId });
      onOpenChange(false);
      setFormError(null);
      setFieldErrors({});
      setForm(blankForm());
    },
    onError: (err: any) => {
      const data = err?.response?.data;
      // Только статус и строковый код: тело ответа несёт введённые значения
      // («Invalid decimal for salary: '<введённое>'», `input` у Pydantic).
      // eslint-disable-next-line no-console
      console.warn('[hr.employees] save error', err?.response?.status,
        typeof data?.code === 'string' ? data.code : undefined);
      // Ошибка создания — автосохранение черновика снова пишет.
      if (!editing) draftWriter.resume();

      // Отказ по выбранному приказу о приёме: остаёмся на «Проверке», текст
      // сервера — в блоке приказа, список перезапрашивается, выбор сброшен.
      if (!editing && typeof data?.code === 'string' && HIRE_ORDER_REFUSALS.has(data.code)) {
        setFieldErrors({});
        setFormError(null);
        setHireError(typeof data.detail === 'string' ? data.detail : null);
        setHireState({ ready: false, body: null });
        setHireReset((n) => n + 1);
        setStep(REVIEW_STEP);
        return;
      }

      const detail = typeof data?.detail === 'string' ? data.detail : null;

      // 403 из card_t2_svc.upsert приходит как ТОЧНАЯ строка
      // "Missing permission: hr.card.<section>.edit" — раскрываем виноватую
      // секцию И подсвечиваем её заголовок (t2Errors), а не только баннер:
      // без t2Errors sectionError всегда undefined, бейдж в заголовке не
      // рисуется, и пользователь видит только общую (сырую английскую) фразу
      // в баннере, не понимая, какая секция виновата.
      const missingPerm = detail ? /Missing permission: hr\.card\.(\w+)\.edit/.exec(detail) : null;
      const section = missingPerm ? T2_SECTIONS.find((s) => s === missingPerm[1]) : undefined;
      if (section) {
        const forbiddenMsg = t('hr.pages.employees.cardT2.forbidden', 'Недостаточно прав для правки этого раздела');
        setOpenSections((prev) => ({ ...prev, [section]: true }));
        setT2Errors((prev) => ({ ...prev, [`${section}.__server`]: forbiddenMsg }));
        setFieldErrors({});
        setFormError(forbiddenMsg);
        return;
      }

      // 422 из того же upsert — "Invalid decimal for <field>: <value>".
      // Клиентский MONEY_RE ловит мусор раньше, так что это почти
      // недостижимо, но если бэкенд всё же его вернул (например, кэш прав
      // устарел не в ту сторону и permission-проверка не сработала первой),
      // раскрываем секцию нужного поля и подсвечиваем именно его — как и
      // клиентская validateT2Money.
      const badDecimal = detail ? /Invalid decimal for (\w+)/.exec(detail) : null;
      const badField = badDecimal ? badDecimal[1]! : null;
      const badSection = badField
        ? T2_SECTIONS.find((s) => SECTION_FIELDS[s].some((f) => f.name === badField))
        : undefined;
      if (badSection && badField) {
        const badNumberMsg = t('hr.pages.employees.cardT2.badNumber', 'Введите число, например 450000 или 450000.50');
        // Мастер открывает шаг этой секции, иначе ошибку не видно.
        if (!editing) setStep(badSection === 'financial' ? 5 : 6);
        setOpenSections((prev) => ({ ...prev, [badSection]: true }));
        setT2Errors((prev) => ({ ...prev, [`${badSection}.${badField}`]: badNumberMsg }));
        setFieldErrors({});
        setFormError(badNumberMsg);
        return;
      }

      // FastAPI 422 — { detail: [{ loc: ["body","field"], msg, type }, ...] }
      if (data && Array.isArray(data.detail)) {
        const fields: Record<string, string> = {};
        const summary: string[] = [];
        for (const item of data.detail) {
          const loc = Array.isArray(item.loc) ? item.loc : [];
          const field = loc.length ? String(loc[loc.length - 1]) : 'unknown';
          fields[field] = item.msg || String(item);
          summary.push(`${field}: ${item.msg || ''}`);
        }
        setFieldErrors(fields);
        setFormError(summary.join(' • '));
        return;
      }

      setFieldErrors({});
      setFormError(
        (typeof data?.detail === 'string' ? data.detail : null) ||
          err?.message ||
          'Не удалось сохранить сотрудника',
      );
    },
  });

  /** Front-side validation that mirrors the backend's required-field set
   * (first_name / last_name / email / department_id / position_id /
   * hire_date). We block the request before it hits the API so the user
   * gets a fast, field-pinned hint instead of a generic 422. */
  const handleSave = () => {
    const errs: Record<string, string> = {};
    if (!editing) {
      // Учётка больше НЕ обязательна: карточку заводят и на человека,
      // которого в платформе ещё нет (данные пришли из ящика или введены
      // руками), а привязать учётку можно позже. Обязательно то, что
      // требует модель.
      if (!form.last_name.trim()) {
        errs.last_name = t('hr.pages.employees.errors.lastNameRequired', 'Укажите фамилию');
      }
      if (!form.email.trim()) {
        errs.email = t('hr.pages.employees.errors.emailRequired', 'Укажите email');
      }
      if (form.department === 'none') {
        errs.department = t('hr.pages.employees.errors.departmentRequired', 'Выберите отдел');
      }
      if (form.position === 'none') {
        errs.position = t('hr.pages.employees.errors.positionRequired', 'Выберите должность');
      }
      if (!form.date_hired) {
        errs.date_hired = t('hr.pages.employees.errors.hireDateRequired', 'Укажите дату приёма');
      }
    }
    // Увольнение раньше приёма. Ни схема, ни база этого не проверяют, так что
    // до формы такую карточку ловить некому — сохранилась бы молча.
    if (datesOutOfOrder(form.date_hired, form.date_dismissed)) {
      errs.date_dismissed = t(
        'hr.pages.employees.errors.dismissedBeforeHired',
        'Дата увольнения раньше даты приёма',
      );
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setFormError(t('hr.pages.employees.errors.fillRequired', 'Заполните обязательные поля'));
      return;
    }
    setFieldErrors({});

    const moneyErrors = validateT2Money(t2Form, editableSections);
    if (Object.keys(moneyErrors).length > 0) {
      // validateT2Money возвращает i18n-КЛЮЧ (модуль cardT2Fields должен
      // оставаться чистым, без t()) — переводим здесь, у формы уже есть
      // useTranslation. Ключ общий с CardT2SectionDialog, поэтому один и тот
      // же текст (и его EN-перевод) показывается в обоих местах.
      const translated = Object.fromEntries(
        Object.entries(moneyErrors).map(([key, i18nKey]) => [
          key,
          t(i18nKey, 'Введите число, например 450000 или 450000.50'),
        ]),
      );
      setT2Errors(translated);
      // Раскрываем секции с ошибками — иначе подсказка не видна под свёрнутым
      // заголовком.
      setOpenSections((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(translated)) next[key.split('.')[0]!] = true;
        return next;
      });
      setFormError(t('hr.pages.employees.errors.fillRequired', 'Заполните обязательные поля'));
      return;
    }
    setT2Errors({});

    setFormError(null);
    saveMutation.mutate();
  };

  const [userPopoverOpen, setUserPopoverOpen] = useState(false);
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [newUserForm, setNewUserForm] = useState(blankNewUser);
  // Почту подставляем из имени, пока её не тронули руками. Флаг нужен именно
  // потому, что подстановка «умная»: без него исправленный адрес затирался бы
  // на следующем нажатии в поле имени, и человек не понял бы, куда делась
  // его правка.
  const [emailEdited, setEmailEdited] = useState(false);
  /** Поля, значения которых пришли из аккаунта, — для подписи под инпутом. */
  const [prefilled, setPrefilled] = useState<Record<string, boolean>>({});

  /**
   * Досев формы данными выбранного аккаунта.
   *
   * Заполняются ТОЛЬКО пустые поля: смена выбранного пользователя не должна
   * молча съедать то, что HR уже напечатал руками. Провал запроса — не ошибка
   * формы: сотрудника всё ещё можно завести, просто телефон придётся ввести
   * самому, поэтому здесь нет ни баннера, ни блокировки сохранения.
   */
  const prefillFromAccount = async (userId: number) => {
    try {
      const prefill = await fetchUserPrefill(userId);
      setForm((prev) => {
        const next = {
          ...prev,
          phone: prev.phone || prefill.phone || '',
          notes: prev.notes || prefill.bio || '',
          avatar_url: prev.avatar_url || prefill.avatar_url || '',
        };
        setPrefilled({
          phone: !prev.phone && !!prefill.phone,
          notes: !prev.notes && !!prefill.bio,
          avatar_url: !prev.avatar_url && !!prefill.avatar_url,
        });
        return next;
      });
    } catch {
      setPrefilled({});
    }
  };
  // Доступы только что заведённой учётки. Живут до закрытия диалога: пароль
  // нигде больше не хранится, и тост здесь не годится — случайно смахнув
  // его, человек теряет единственный способ войти.
  const [createdCredentials, setCreatedCredentials] = useState<
    { email: string; password: string } | null
  >(null);

  const [positionPopoverOpen, setPositionPopoverOpen] = useState(false);
  const [createPositionOpen, setCreatePositionOpen] = useState(false);
  const [newPositionForm, setNewPositionForm] = useState<{
    title: string;
    department_id: string;
    weight: string;
    grade: string;
    description: string;
  }>({ title: '', department_id: '', weight: '100', grade: '1', description: '' });
  const [newPositionError, setNewPositionError] = useState<string | null>(null);

  const createPositionMutation = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        title: newPositionForm.title.trim(),
        department_id: Number(newPositionForm.department_id),
        weight: Number(newPositionForm.weight) || 100,
        grade: Number(newPositionForm.grade) || 1,
        description: newPositionForm.description || undefined,
      };
      return createPosition(payload);
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['hr-positions'] });
      queryClient.invalidateQueries({ queryKey: ['hr-positions-v1'] });
      setForm((prev) => ({
        ...prev,
        position: String(created.id),
        // Если у новой должности задан отдел и в форме отдел ещё не выбран —
        // подставим его, чтобы создать сотрудника одним движением.
        department: prev.department && prev.department !== 'none'
          ? prev.department
          : (created.department_id ? String(created.department_id) : prev.department),
      }));
      setCreatePositionOpen(false);
      setNewPositionForm({ title: '', department_id: '', weight: '100', grade: '1', description: '' });
      setNewPositionError(null);
    },
    onError: (err) => setNewPositionError(
      explainedDetail(err) || 'Не удалось создать должность',
    ),
  });

  const startCreatePosition = () => {
    setPositionPopoverOpen(false);
    setNewPositionError(null);
    setNewPositionForm({
      title: '',
      // Preselect the department picked on the employee form, if any.
      department_id: form.department && form.department !== 'none' ? form.department : '',
      weight: '100',
      grade: '1',
      description: '',
    });
    setCreatePositionOpen(true);
  };

  // ─── Отдел: комбобокс с поиском + создание на месте ───────────────────────
  // Раньше отдел был обычным <Select> без поиска и без возможности завести
  // новый — при том что должность рядом и искалась, и создавалась. Из-за этого
  // сотрудника нельзя было оформить «одним заходом», если отдела ещё нет.
  const [departmentPopoverOpen, setDepartmentPopoverOpen] = useState(false);
  const [createDepartmentOpen, setCreateDepartmentOpen] = useState(false);
  const [newDepartmentForm, setNewDepartmentForm] = useState({ name: '', description: '' });
  const [newDepartmentError, setNewDepartmentError] = useState<string | null>(null);

  const createDepartmentMutation = useMutation({
    mutationFn: () => createDepartment({
      name: newDepartmentForm.name.trim(),
      description: newDepartmentForm.description.trim() || undefined,
    }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['hr-departments'] });
      setForm((prev) => ({ ...prev, department: String(created.id) }));
      setCreateDepartmentOpen(false);
      setNewDepartmentForm({ name: '', description: '' });
      setNewDepartmentError(null);
    },
    onError: (err) => setNewDepartmentError(
      explainedDetail(err) || 'Не удалось создать отдел',
    ),
  });

  const startCreateDepartment = () => {
    setDepartmentPopoverOpen(false);
    setNewDepartmentError(null);
    setNewDepartmentForm({ name: '', description: '' });
    setCreateDepartmentOpen(true);
  };

  const createUserMutation = useMutation({
    mutationFn: async (data: typeof newUserForm) => {
      return createEmployeeUser(data);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['hr-employee-users'] });
      // Учётка выбрана в форме, а её данные сразу уезжают в поля карточки —
      // ради этого её и заводили, не выходя из формы сотрудника.
      setForm((prev) => ({
        ...prev,
        user: String(data.id),
        first_name: data.first_name || prev.first_name,
        last_name: data.last_name || prev.last_name,
        middle_name: data.patronymic || prev.middle_name,
        email: data.email || prev.email,
      }));
      setNewUserForm(blankNewUser());
      setEmailEdited(false);
      setUserPopoverOpen(false);
      // Диалог НЕ закрывается: сначала человек забирает пароль. Без него
      // заведённая учётка бесполезна — войти ею будет нечем.
      if (data.generated_password) {
        setCreatedCredentials({ email: data.email, password: data.generated_password });
      } else {
        setCreateUserOpen(false);
      }
    },
  });

  // ─── Мастер: переходы, создание, закрытие ────────────────────────────────
  const selectedUser = users?.find((u) => String(u.id) === form.user) ?? null;

  /** Итог приказа о приёме после создания (спека волны 3 §2.6 п.5). */
  function hireOrderToast(result: HireOrderResult | null | undefined) {
    if (!result) return;
    const number = result.registration?.label ?? t('hr.pages.employees.hireOrder.noNumber', 'без номера');
    const history = result.history_written
      ? `, ${t('hr.pages.employees.hireOrder.toast.history', 'запись о приёме внесена в кадровую историю')}`
      : '';
    // Ссылка и совет — только держателю `hr.orders: view`: без права ссылка вела бы на 403.
    const tail = canViewOrders
      ? t('hr.pages.employees.hireOrder.toast.sendFromOrders', 'отправьте из раздела «Кадровые приказы»')
      : t('hr.pages.employees.hireOrder.toast.askResponsible', 'сообщите ответственному за кадровые приказы');
    const options = canViewOrders
      ? { action: { label: t('hr.pages.employees.hireOrder.toast.open', 'Открыть приказ'), onClick: () => navigate(`/hr/orders/${result.id}`) } }
      : undefined;
    switch (result.state) {
      case 'pending':
        toast.success(result.linked
          ? t('hr.pages.employees.hireOrder.toast.linkedPending', 'Карточка связана с приказом {{number}}, он на согласовании', { number })
          : t('hr.pages.employees.hireOrder.toast.createdPending', 'Приказ о приёме отправлен на согласование'));
        return;
      case 'approved':
        toast.success((result.linked
          ? t('hr.pages.employees.hireOrder.toast.linkedApproved', 'Карточка связана с приказом {{number}}', { number })
          : t('hr.pages.employees.hireOrder.toast.createdApproved', 'Приказ о приёме утверждён сразу — маршрут не потребовал решений'))
          + history);
        return;
      case 'rework':
        toast.warning(`${t('hr.pages.employees.hireOrder.toast.linkedRework',
          'Карточка связана с приказом {{number}}; он на доработке — исправьте и отправьте его на согласование', { number })} — ${tail}`,
        options);
        return;
      case 'draft': {
        const code = result.error?.code;
        const text = code === 'route_not_configured'
          ? t('hr.pages.employees.hireOrder.toast.draftNoRoute', 'Приказ о приёме сохранён черновиком: маршрут согласования не настроен')
          : code === 'service_disabled'
            ? t('hr.pages.employees.hireOrder.toast.draftDisabled', 'Приказ о приёме сохранён черновиком: согласования выключены')
            : t('hr.pages.employees.hireOrder.toast.draftFailed', 'Приказ о приёме сохранён черновиком: отправить не удалось');
        toast.warning(`${text} — ${tail}`, options);
        return;
      }
      default:
    }
  }

  const showStepErrors = (errs: Record<string, string>) => {
    const fields: Record<string, string> = {};
    const sectionErrors: Record<string, string> = {};
    for (const [key, text] of Object.entries(errs)) {
      if (key.includes('.')) sectionErrors[key] = text;
      else fields[key] = text;
    }
    setFieldErrors(fields);
    setT2Errors(sectionErrors);
    setFormError(t('hr.pages.employees.errors.fillRequired', 'Заполните обязательные поля'));
  };
  const clearStepErrors = () => {
    setFieldErrors({});
    setT2Errors({});
    setFormError(null);
  };

  /** Переход на шаг (кнопка шага, «Далее», «Назад») — без проверки; черновик
   *  пишется сразу, если есть правки или он уже на сервере. */
  const goToStep = (target: number) => {
    // Клик по текущему шагу — не переход: блок приказа остаётся смонтированным
    // и готовность заново не сообщит, а «Создать» осталась бы выключенной.
    if (target === currentStep) return;
    clearStepErrors();
    // Блок приказа на «Проверке» заново сообщит готовность.
    setHireState({ ready: false, body: null });
    setHireError(null);
    setStep(target);
    setFurthest((prev) => Math.max(prev, target));
    void draftWriter.flushNow(target);
  };
  const goNext = () => {
    const errs = validateStep(currentStep, form, t2Form, selectedUser, tr);
    if (Object.keys(errs).length > 0) {
      showStepErrors(errs);
      return;
    }
    const next = wizardSteps[wizardSteps.indexOf(currentStep) + 1];
    if (next !== undefined) goToStep(next);
  };
  const goBack = () => {
    const prev = wizardSteps[wizardSteps.indexOf(currentStep) - 1];
    if (prev !== undefined) goToStep(prev);
  };

  /** «Создать»: все видимые шаги — первый с ошибкой открывается; затем
   *  автосохранение замораживается (PUT в полёте дожидается) и уходит POST. */
  const handleCreate = async () => {
    for (const n of wizardSteps) {
      const errs = validateStep(n, form, t2Form, selectedUser, tr);
      if (Object.keys(errs).length > 0) {
        setStep(n);
        showStepErrors(errs);
        return;
      }
    }
    // Выбор приказа — в момент нажатия: пока `settle()` ждёт PUT черновика,
    // блок «Приказ о приёме» может перезапросить список и на это время
    // отдать `body: null`. Ответа ещё нет — не отправляем, остаёмся на «Проверке».
    const hireOrder = hireBodyRef.current;
    if (!hireState.ready || !hireOrder) {
      setStep(REVIEW_STEP);
      return;
    }
    clearStepErrors();
    setSettling(true);
    try {
      await draftWriter.settle();
    } finally {
      setSettling(false);
    }
    saveMutation.mutate(hireOrder);
  };

  const closeWizard = () => {
    setConfirmDiscard(false);
    onOpenChange(false);
  };
  /** Закрытие пользователем («Свернуть», крестик, Esc, клик мимо, «Оставить»):
   *  незаписанное сохраняется сразу, черновик остаётся. */
  const collapseWizard = () => {
    if (!createdRef.current) void draftWriter.flushDirty();
    closeWizard();
  };
  const cancelWizard = () => {
    if (sessionKind === 'ready' && (draftWriter.onServer || draftWriter.dirty)) {
      setConfirmDiscard(true);
      return;
    }
    closeWizard();
  };
  const discardDraft = async () => {
    setSettling(true);
    await draftWriter.settle();
    try {
      await deleteEmployeeDraft();
      queryClient.invalidateQueries({ queryKey: DRAFT_QUERY_KEY });
      closeWizard();
    } catch {
      toast.error(t('hr.pages.employees.draft.deleteFailed', 'Не удалось удалить черновик'));
      draftWriter.resume();
    } finally {
      setSettling(false);
    }
  };

  // ─── Блоки полей ─────────────────────────────────────────────────────────
  // Одни и те же блоки рендерят и правка (подряд, как раньше), и шаги мастера.

  const prefillButtonRow = (
    <div className="flex justify-end">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-2"
        onClick={() => setPrefillOpen(true)}
        disabled={editing ? !canWriteBasic : !canCreateEmployee}
      >
        <Sparkles className="h-4 w-4" />
        {t('hr.pages.employees.prefill.open', 'Подтянуть данные')}
      </Button>
    </div>
  );

  const userField = editing ? (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.user')}
      <Input
        value={editing.user_id
          ? `${users?.find((u) => u.id === editing.user_id)?.full_name || `#${editing.user_id}`}`
          : t('hr.pages.employees.prefill.noAccount', 'Учётная запись не привязана')}
        readOnly
      />
    </label>
  ) : (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.user')}
      <Popover open={userPopoverOpen} onOpenChange={setUserPopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={userPopoverOpen}
            className="w-full justify-between font-normal"
          >
            {form.user && form.user !== 'none'
              ? users?.find((u) => String(u.id) === form.user)?.full_name || t('hr.pages.employees.placeholders.selectUser')
              : t('hr.pages.employees.placeholders.selectUser')}
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[400px] p-0" align="start">
          <Command>
            <CommandInput placeholder={t('hr.pages.employees.searchUser')} />
            {canManageUserOptions && (
              <ComboboxCreateAction
                icon={UserPlus}
                label={t('hr.pages.employees.createUser')}
                onClick={() => {
                  setUserPopoverOpen(false);
                  // Чистим форму на открытии: иначе пароль от
                  // прошлой отменённой попытки достался бы
                  // следующему пользователю.
                  setNewUserForm(blankNewUser());
                  setEmailEdited(false);
                  setCreateUserOpen(true);
                }}
              />
            )}
            <CommandList>
              <CommandEmpty>{t('hr.pages.employees.noUserFound')}</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value="none"
                  onSelect={() => {
                    setForm({ ...form, user: 'none' });
                    setUserPopoverOpen(false);
                  }}
                >
                  <Check className={cn("mr-2 h-4 w-4", form.user === 'none' ? "opacity-100" : "opacity-0")} />
                  {t('hr.pages.employees.placeholders.selectUser')}
                </CommandItem>
                {users?.map((u) => (
                  <CommandItem
                    key={u.id}
                    value={`${u.full_name} ${u.email}`}
                    onSelect={() => {
                      // Выбор учётки — это и есть «подтянуть»:
                      // раньше отсюда уезжали только имя,
                      // фамилия и почта, хотя телефон и отчество
                      // в учётке уже были. Пустое поле учётки не
                      // затирает введённое руками.
                      //
                      // Здесь — только то, что несёт СТРОКА
                      // СПИСКА, чтобы форма не мигала в ожидании
                      // запроса. «О себе» и аватар в списке не
                      // приезжают (он бывает на сотни строк) —
                      // их досевает prefillFromAccount ниже.
                      setForm({
                        ...form,
                        user: String(u.id),
                        first_name: u.first_name || form.first_name,
                        last_name: u.last_name || form.last_name,
                        middle_name: u.patronymic || form.middle_name,
                        email: u.email || form.email,
                        phone: u.phone || form.phone,
                      });
                      setUserPopoverOpen(false);
                      prefillFromAccount(u.id);
                    }}
                  >
                    <Check className={cn("mr-2 h-4 w-4", form.user === String(u.id) ? "opacity-100" : "opacity-0")} />
                    {u.full_name} ({u.email})
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </label>
  );

  const statusField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.status')}
      {/* При создании статус — часть новой карточки: тот же признак,
          что у отдела и должности (T10-B финальной волны блока I). */}
      <Select value={form.status} onValueChange={(value) => setForm({ ...form, status: value })} disabled={editing ? !canWriteBasic : !canCreateEmployee}>
        <SelectTrigger>
          <SelectValue placeholder={t('hr.pages.employees.placeholders.selectStatus')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="active">{t('hr.pages.employees.status.active')}</SelectItem>
          <SelectItem value="inactive">{t('hr.pages.employees.status.inactive', 'Неактивен')}</SelectItem>
          {/* Увольнение — это перевод, а не правка карточки: бэкенд
              (apps/hr/views.py::_update_employee) требует
              EMPLOYEES_TRANSFER для status ∈ {terminated, suspended,
              rejected}, поэтому пункт закрыт тем же признаком, что
              отдел и должность (`disabled`, как принято в этом
              диалоге для недоступных полей), а не общим
              `canWriteBasic` — иначе middle выбирал бы «уволен» и
              получал 403. При создании транспорт другой
              (`EMPLOYEES_CREATE`, без проверки статуса), там пункт
              открыт как раньше. */}
          <SelectItem value="terminated" disabled={editing ? !canTransferEmployee : false}>
            {t('hr.pages.employees.status.terminated', 'Уволен')}
          </SelectItem>
        </SelectContent>
      </Select>
    </label>
  );

  /* ФИО и почта — собственные поля карточки. Раньше их брали из
     выбранной учётки в момент отправки, и завести сотрудника без
     учётки было нельзя в принципе. */
  const namesRow = (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <label className="grid gap-2 text-sm">
        {t('hr.pages.employees.fields.lastName')}
        <Input
          value={form.last_name}
          maxLength={HR_LIMITS.personName}
          readOnly={!canWriteBasic}
          onChange={(e) => setForm({ ...form, last_name: e.target.value })}
        />
        {fieldErrors.last_name && (
          <span className="text-xs text-destructive">{fieldErrors.last_name}</span>
        )}
      </label>
      <label className="grid gap-2 text-sm">
        {t('hr.pages.employees.fields.firstName')}
        <Input
          value={form.first_name}
          maxLength={HR_LIMITS.personName}
          readOnly={!canWriteBasic}
          onChange={(e) => setForm({ ...form, first_name: e.target.value })}
        />
        {fieldErrors.first_name && (
          <span className="text-xs text-destructive">{fieldErrors.first_name}</span>
        )}
      </label>
      <label className="grid gap-2 text-sm">
        {t('hr.pages.employees.fields.patronymic')}
        <Input
          value={form.middle_name}
          maxLength={HR_LIMITS.personName}
          readOnly={!canWriteBasic}
          onChange={(e) => setForm({ ...form, middle_name: e.target.value })}
        />
      </label>
    </div>
  );

  const emailField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.email')}
      <Input
        type="email"
        value={form.email}
        maxLength={HR_LIMITS.email}
        readOnly={!canWriteBasic}
        onChange={(e) => setForm({ ...form, email: e.target.value })}
      />
      {fieldErrors.email && (
        <span className="text-xs text-destructive">{fieldErrors.email}</span>
      )}
    </label>
  );

  /* Подсказка о совпадении. Появляется, только когда набрано
     что-то опознающее (почта, телефон или ФИО целиком) — см.
     matchQueryIsAnswerable. */
  const matchNotice = canCreateEmployee && (
    <EmployeeMatchNotice
      email={form.email}
      phone={form.phone}
      firstName={form.first_name}
      lastName={form.last_name}
      patronymic={form.middle_name}
      excludeEmployeeId={editing?.id ?? null}
      onOpenEmployee={(employee) => navigate(`/hr/employees/${employee.id}`)}
      onUseUser={() => setPrefillOpen(true)}
    />
  );

  const departmentField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.department')}
      <Popover open={departmentPopoverOpen} onOpenChange={setDepartmentPopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={departmentPopoverOpen}
            className="w-full justify-between font-normal"
            disabled={editing ? !canTransferEmployee : !canCreateEmployee}
          >
            <span className="truncate">
              {form.department && form.department !== 'none'
                ? departments?.find((d) => String(d.id) === form.department)?.name
                  || t('hr.pages.employees.placeholders.selectDepartment')
                : t('hr.pages.employees.placeholders.selectDepartment')}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[--radix-popover-trigger-width] min-w-[320px] p-0" align="start">
          <Command>
            <CommandInput placeholder={t('hr.pages.employees.searchDepartment', 'Поиск отдела…')} />
            {(editing ? canTransferEmployee : canCreateEmployee) && (
              <ComboboxCreateAction
                icon={Plus}
                label={t('hr.pages.employees.createDepartment', 'Создать новый отдел')}
                onClick={startCreateDepartment}
              />
            )}
            <CommandList>
              <CommandEmpty>{t('hr.pages.employees.noDepartmentFound', 'Отдел не найден')}</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value="none"
                  onSelect={() => {
                    setForm({ ...form, department: 'none' });
                    setDepartmentPopoverOpen(false);
                  }}
                >
                  <Check className={cn('mr-2 h-4 w-4', form.department === 'none' ? 'opacity-100' : 'opacity-0')} />
                  {t('hr.common.noDepartment')}
                </CommandItem>
                {departments?.map((dept) => (
                  <CommandItem
                    key={dept.id}
                    value={dept.name}
                    onSelect={() => {
                      setForm({ ...form, department: String(dept.id) });
                      setDepartmentPopoverOpen(false);
                    }}
                  >
                    <Check className={cn('mr-2 h-4 w-4', form.department === String(dept.id) ? 'opacity-100' : 'opacity-0')} />
                    <span className="flex-1 truncate">{dept.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {fieldErrors.department && (
        <span className="text-xs text-destructive">{fieldErrors.department}</span>
      )}
    </label>
  );

  const positionField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.position')}
      <Popover open={positionPopoverOpen} onOpenChange={setPositionPopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={positionPopoverOpen}
            className="w-full justify-between font-normal"
            disabled={editing ? !canTransferEmployee : !canCreateEmployee}
          >
            <span className="flex items-center gap-2 truncate">
              {form.position && form.position !== 'none' ? (
                <>
                  <span className="truncate">
                    {positions?.find((p) => String(p.id) === form.position)?.title
                      || t('hr.pages.employees.placeholders.selectPosition')}
                  </span>
                  {positions?.find((p) => String(p.id) === form.position)?.is_system && (
                    <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />
                  )}
                </>
              ) : (
                t('hr.pages.employees.placeholders.selectPosition')
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[--radix-popover-trigger-width] min-w-[320px] p-0" align="start">
          <Command>
            <CommandInput placeholder={t('hr.pages.employees.searchPosition', 'Поиск должности…')} />
            {(editing ? canTransferEmployee : canCreateEmployee) && (
              <ComboboxCreateAction
                icon={Plus}
                label={t('hr.pages.employees.createPosition', 'Создать новую должность')}
                onClick={startCreatePosition}
              />
            )}
            <CommandList>
              <CommandEmpty>{t('hr.pages.employees.noPositionFound', 'Должность не найдена')}</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value="none"
                  onSelect={() => {
                    setForm({ ...form, position: 'none' });
                    setPositionPopoverOpen(false);
                  }}
                >
                  <Check className={cn('mr-2 h-4 w-4', form.position === 'none' ? 'opacity-100' : 'opacity-0')} />
                  {t('hr.common.noPosition')}
                </CommandItem>
                {positions?.map((pos) => (
                  <CommandItem
                    key={pos.id}
                    value={`${pos.title} ${pos.department_name ?? ''}`}
                    onSelect={() => {
                      setForm({ ...form, position: String(pos.id) });
                      setPositionPopoverOpen(false);
                    }}
                  >
                    <Check className={cn('mr-2 h-4 w-4', form.position === String(pos.id) ? 'opacity-100' : 'opacity-0')} />
                    <span className="flex-1 truncate">{pos.title}</span>
                    {pos.is_system && (
                      <span
                        className="ml-2 inline-flex items-center gap-1 rounded border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        title="Системная должность — нельзя удалить или переименовать"
                      >
                        <Lock className="h-3 w-3" /> сист.
                      </span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {fieldErrors.position && (
        <span className="text-xs text-destructive">{fieldErrors.position}</span>
      )}
    </label>
  );

  const phoneField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.phone')}
      <PhoneInput value={form.phone} onChange={(v) => setForm({ ...form, phone: v })} />
      {prefilled.phone && (
        <span className="text-xs text-muted-foreground">
          {t('hr.pages.employees.fromAccount', 'Подставлено из аккаунта')}
        </span>
      )}
    </label>
  );

  const dateHiredField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.dateHired')}
      <DateInput value={form.date_hired} onChange={(value) => setForm({ ...form, date_hired: value })} />
      {fieldErrors.date_hired && (
        <span className="text-xs text-destructive">{fieldErrors.date_hired}</span>
      )}
    </label>
  );

  const dateDismissedField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.dateDismissed')}
      {fieldErrors.date_dismissed && (
        <span className="text-xs text-destructive">{fieldErrors.date_dismissed}</span>
      )}
      <DateInput value={form.date_dismissed} readOnly={!canTransferEmployee} onChange={(value) => setForm({ ...form, date_dismissed: value })} />
    </label>
  );

  /* Табельный номер (личное дело, этап 3): уникален в компании,
     занятый — 409 с понятным текстом от сервера. */
  const personnelNumberField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.personnelNumber', 'Табельный номер')}
      {fieldErrors.personnel_number && (
        <span className="text-xs text-destructive">{fieldErrors.personnel_number}</span>
      )}
      <Input
        value={form.personnel_number}
        maxLength={32}
        readOnly={!canWriteBasic}
        onChange={(e) => setForm({ ...form, personnel_number: e.target.value })}
      />
    </label>
  );

  const notesField = (
    <label className="grid gap-2 text-sm">
      {t('hr.pages.employees.fields.notes')}
      <Textarea value={form.notes} readOnly={!canWriteBasic} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      {prefilled.notes && (
        <span className="text-xs text-muted-foreground">
          {t('hr.pages.employees.fromAccount', 'Подставлено из аккаунта')}
        </span>
      )}
    </label>
  );

  const t2Fields = (section: CardT2Section) => {
    const canEdit = editableSections.includes(section);
    return SECTION_FIELDS[section].map((f) => {
      const errorKey = `${section}.${f.name}`;
      return (
        <div key={f.name} className="grid gap-1.5">
          <Label htmlFor={`t2-${section}-${f.name}`} className="text-sm">
            {t(f.labelKey, f.labelFallback)}
          </Label>
          <T2FieldInput
            id={`t2-${section}-${f.name}`}
            field={f}
            readOnly={!canEdit}
            value={t2Form[section][f.name] ?? ''}
            onChange={(value) =>
              setT2Form((prev) => ({
                ...prev,
                [section]: { ...prev[section], [f.name]: value },
              }))
            }
            invalid={Boolean(t2Errors[errorKey])}
          />
          {t2Errors[errorKey] && (
            <p className="text-xs text-destructive">{t2Errors[errorKey]}</p>
          )}
        </div>
      );
    });
  };

  const formErrorBanner = formError && (
    <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {formError}
    </div>
  );

  // ─── Правка: прежняя форма целиком ──────────────────────────────────────
  const editLayout = editing && (
    <div className="grid gap-4">
      {/* Прав на правку нет — поля молча становятся read-only, а кнопка
          «Сохранить» остаётся живой и приводит к 403. Говорим об этом
          сразу: ссылки нет намеренно, права выдаёт кадровая служба. */}
      <PrerequisiteNotice
        items={[{
          when: !canWriteBasic,
          text: t(
            'hr.pages.employees.readOnlyNotice',
            'Карточка открыта только для просмотра — правка полей требует прав кадровой службы',
          ),
        }]}
      />
      {/* «Подтянуть данные» доступно и при создании, и при
          редактировании: в режиме правки это единственный способ
          привязать учётку к уже заведённой карточке (PATCH поле
          user_id не принимает). */}
      {prefillButtonRow}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {userField}
        {statusField}
      </div>

      {namesRow}

      {emailField}

      {matchNotice}

      {/* Отдел идёт ПЕРЕД должностью: должность принадлежит отделу,
          и выбранный отдел подставляется в форму создания должности —
          обратный порядок заставлял бы возвращаться назад. */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {departmentField}
        {positionField}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {phoneField}
        {dateHiredField}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {dateDismissedField}
        {personnelNumberField}
      </div>

      {notesField}

      {visibleSections.map((section) => {
        const title = SECTION_TITLE[section];
        const sectionError = Object.entries(t2Errors)
          .find(([key]) => key.startsWith(`${section}.`))?.[1];
        return (
          <Collapsible
            key={section}
            open={openSections[section] ?? false}
            onOpenChange={(o) => setOpenSections((prev) => ({ ...prev, [section]: o }))}
            className="rounded-lg border"
          >
            <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3 text-sm font-medium hover:bg-muted/40">
              <span>{t(title.key, title.fallback)}</span>
              <span className="flex items-center gap-2">
                {!t2Loaded && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {t('hr.pages.employees.cardT2.loading', 'Загрузка…')}
                  </span>
                )}
                {sectionError && (
                  <span className="text-xs font-normal text-destructive">
                    {t('hr.pages.employees.cardT2.sectionHasError', 'Проверьте поля')}
                  </span>
                )}
                <ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid grid-cols-1 gap-3 border-t p-4 md:grid-cols-2">
              {t2Fields(section)}
            </CollapsibleContent>
          </Collapsible>
        );
      })}

      {formErrorBanner}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            onOpenChange(false);
            navigate(`/hr/employees/${editing.id}`);
          }}
          className="gap-1.5"
        >
          <IdCard className="h-4 w-4" />
          {t('hr.pages.employees.openCard', 'Открыть карточку')}
        </Button>
        <Button
          variant="outline"
          type="button"
          onClick={() => setShareOpen(true)}
          className="gap-1.5"
        >
          <Share2 className="h-4 w-4" />
          {t('hr.pages.employees.actions.share', 'Поделиться')}
        </Button>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('hr.common.cancel', 'Отмена')}
          </Button>
          <Button onClick={handleSave} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? t('hr.common.saving', 'Сохранение...') : t('hr.common.save', 'Сохранить')}
          </Button>
        </div>
      </div>
    </div>
  );

  // ─── Создание: мастер ────────────────────────────────────────────────────
  const statusLabel = (status: string) => (
    STATUS_TO_BACKEND[status] === 'terminated' ? t('hr.pages.employees.status.terminated', 'Уволен')
      : STATUS_TO_BACKEND[status] === 'inactive' ? t('hr.pages.employees.status.inactive', 'Неактивен')
        : t('hr.pages.employees.status.active')
  );
  const reviewRow = (label: string, value: string | null | undefined) => (
    <div className="grid grid-cols-1 gap-0.5 py-1.5 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value || '—'}</dd>
    </div>
  );
  const reviewNames = creationNames(form, selectedUser);
  const reviewStep = (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        {t('hr.pages.employees.wizard.review.hint', 'Проверьте данные и нажмите «Создать».')}
      </p>
      <HireOrderChoice
        mode={createsNoHireOrder(form.status) ? 'terminated' : canViewOrders ? 'search' : 'noRight'}
        names={reviewNames}
        form={{ department: form.department, position: form.position, date_hired: form.date_hired }}
        serverError={hireError}
        resetToken={hireReset}
        onStateChange={setHireState}
      />
      <dl className="divide-y rounded-lg border px-3 text-sm">
        {reviewRow(t('hr.pages.employees.fields.user'), selectedUser?.full_name
          ?? t('hr.pages.employees.wizard.review.noAccount', 'Без учётной записи'))}
        {reviewRow(t('hr.pages.employees.fields.lastName'), reviewNames.last_name)}
        {reviewRow(t('hr.pages.employees.fields.firstName'), reviewNames.first_name)}
        {reviewRow(t('hr.pages.employees.fields.patronymic'), reviewNames.middle_name)}
        {reviewRow(t('hr.pages.employees.fields.email'), form.email)}
        {reviewRow(t('hr.pages.employees.fields.phone'), form.phone)}
        {reviewRow(t('hr.pages.employees.fields.department'),
          departments?.find((d) => String(d.id) === form.department)?.name)}
        {reviewRow(t('hr.pages.employees.fields.position'),
          positions?.find((p) => String(p.id) === form.position)?.title)}
        {reviewRow(t('hr.pages.employees.fields.status'), statusLabel(form.status))}
        {reviewRow(t('hr.pages.employees.fields.dateHired'), form.date_hired
          ? form.date_hired.split('-').reverse().join('.') : '')}
        {reviewRow(t('hr.pages.employees.fields.personnelNumber', 'Табельный номер'), form.personnel_number.trim())}
        {wizardSections.map((section) => {
          const count = SECTION_FIELDS[section].filter((f) => (t2Form[section][f.name] ?? '').trim() !== '').length;
          const title = SECTION_TITLE[section];
          return (
            <div key={section}>
              {reviewRow(t(title.key, title.fallback), count > 0
                ? t('hr.pages.employees.wizard.review.sectionFilled', 'Заполнено полей: {{count}}', { count })
                : t('hr.pages.employees.wizard.review.sectionEmpty', 'Не заполнено'))}
            </div>
          );
        })}
      </dl>
    </div>
  );

  const stepBody = (n: number) => {
    switch (n) {
      case 1:
        return (
          <div className="grid gap-4">
            {prefillButtonRow}
            {userField}
            <p className="text-xs text-muted-foreground">
              {t('hr.pages.employees.wizard.accountHint', 'Учётная запись необязательна — её можно привязать позже.')}
            </p>
          </div>
        );
      case 2:
        return (
          <div className="grid gap-4">
            {namesRow}
            {emailField}
            {phoneField}
            {notesField}
            {matchNotice}
          </div>
        );
      case 3:
        return (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {departmentField}
            {positionField}
          </div>
        );
      case 4:
        return (
          <div className="grid gap-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {statusField}
              {dateHiredField}
            </div>
            {personnelNumberField}
          </div>
        );
      case 5:
      case 6: {
        const section: CardT2Section = n === 5 ? 'financial' : 'personal';
        const title = SECTION_TITLE[section];
        return (
          <section className="grid gap-3" aria-label={t(title.key, title.fallback)}>
            <h3 className="text-sm font-medium">{t(title.key, title.fallback)}</h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{t2Fields(section)}</div>
          </section>
        );
      }
      default:
        return reviewStep;
    }
  };

  const wizardBusy = settling || saveMutation.isPending;
  const isFirstStep = wizardSteps.indexOf(currentStep) <= 0;
  const createLayout = editing ? null : permissions.isLoading ? (
    <p className="py-6 text-center text-sm text-muted-foreground">
      {t('hr.pages.employees.wizard.loading', 'Загрузка…')}
    </p>
  ) : !canCreateEmployee ? (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        {t('hr.pages.employees.wizard.noRight', 'Создавать карточки сотрудников может тот, у кого есть право создания')}
      </p>
      <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {t('hr.pages.employees.wizard.close', 'Закрыть')}
        </Button>
      </div>
    </div>
  ) : (
    <div className="grid gap-4">
      <WizardProgress steps={wizardSteps} current={currentStep} furthest={furthest}
        onGo={goToStep} disabled={wizardBusy} />
      {sessionKind === 'unavailable' && (
        <p role="note" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {t('hr.pages.employees.wizard.draftUnavailable',
            'Черновик сейчас недоступен: введённое не сохранится, если закрыть окно')}
        </p>
      )}
      {stepBody(currentStep)}
      {formErrorBanner}
      {confirmDiscard ? (
        <div role="alert" className="grid gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <p className="font-medium">{t('hr.pages.employees.wizard.discardTitle', 'Удалить черновик?')}</p>
          <p className="text-muted-foreground">
            {t('hr.pages.employees.wizard.discardHint', 'Введённое в мастере пропадёт и с этого, и с других устройств.')}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={collapseWizard} disabled={settling}>
              {t('hr.pages.employees.wizard.keep', 'Оставить')}
            </Button>
            <Button type="button" variant="destructive" onClick={() => { void discardDraft(); }} disabled={settling}>
              {t('hr.pages.employees.wizard.discard', 'Удалить')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={cancelWizard} disabled={wizardBusy}>
            {t('hr.common.cancel', 'Отмена')}
          </Button>
          {sessionKind === 'ready' && (
            <Button type="button" variant="ghost" onClick={collapseWizard} disabled={wizardBusy}>
              {t('hr.pages.employees.wizard.collapse', 'Свернуть')}
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            {!isFirstStep && (
              <Button type="button" variant="outline" onClick={goBack} disabled={wizardBusy}>
                {t('hr.pages.employees.wizard.back', 'Назад')}
              </Button>
            )}
            {currentStep === REVIEW_STEP ? (
              <Button type="button" onClick={() => { void handleCreate(); }} disabled={wizardBusy || !hireState.ready}>
                {saveMutation.isPending
                  ? t('hr.pages.employees.wizard.creating', 'Создание…')
                  : t('hr.pages.employees.wizard.create', 'Создать')}
              </Button>
            ) : (
              <Button type="button" onClick={goNext} disabled={wizardBusy}>
                {t('hr.pages.employees.wizard.next', 'Далее')}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={editing ? onOpenChange : (next) => { if (!next) collapseWizard(); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? t('hr.pages.employees.edit') : t('hr.pages.employees.new')}</DialogTitle>
          </DialogHeader>
          {editing ? editLayout : createLayout}
        </DialogContent>
      </Dialog>

      {editing && (
        <ShareEmployeeDialog
          open={shareOpen}
          employee={{
            id: editing.id,
            full_name: editing.full_name
              || [editing.last_name, editing.first_name, editing.middle_name].filter(Boolean).join(' ')
              || editing.email,
          }}
          onClose={() => setShareOpen(false)}
        />
      )}

      {/* Create Department Dialog */}
      {/* Создание отдела прямо из карточки сотрудника — чтобы не уходить на
          HR → Отделы и не терять заполненную форму. Полей ровно два: бэкенд
          требует только name, остальное (руководитель, родитель) настраивается
          на своей странице. */}
      <Dialog open={createDepartmentOpen} onOpenChange={setCreateDepartmentOpen}>
        <DialogContent className="max-w-lg" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-4 w-4" />
              {t('hr.pages.employees.createDepartmentTitle', 'Новый отдел')}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <label className="grid gap-1.5 text-sm">
              {t('hr.pages.departments.fields.name', 'Название')}
              <Input
                autoFocus
                value={newDepartmentForm.name}
                onChange={(e) => setNewDepartmentForm({ ...newDepartmentForm, name: e.target.value })}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              {t('hr.pages.departments.fields.description', 'Описание')}
              <Textarea
                value={newDepartmentForm.description}
                onChange={(e) => setNewDepartmentForm({ ...newDepartmentForm, description: e.target.value })}
                rows={2}
              />
            </label>
            {newDepartmentError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {newDepartmentError}
              </div>
            )}
            <div className="mt-2 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCreateDepartmentOpen(false)}>
                {t('hr.common.cancel')}
              </Button>
              <Button
                onClick={() => createDepartmentMutation.mutate()}
                disabled={!newDepartmentForm.name.trim() || createDepartmentMutation.isPending}
              >
                {createDepartmentMutation.isPending ? t('hr.common.saving') : t('hr.common.save')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Create Position Dialog */}
      <Dialog open={createPositionOpen} onOpenChange={setCreatePositionOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Briefcase className="h-4 w-4" />
              {t('hr.pages.employees.createPositionTitle', 'Новая должность')}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <label className="grid gap-1.5 text-sm">
              {t('hr.pages.positions.fields.title')}
              <Input
                value={newPositionForm.title}
                onChange={(e) => setNewPositionForm({ ...newPositionForm, title: e.target.value })}
                placeholder={t('hr.pages.employees.positionTitlePlaceholder', 'Например, Старший аналитик')}
                autoFocus
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              {t('hr.pages.positions.fields.department')}
              <Select
                value={newPositionForm.department_id || 'none'}
                onValueChange={(v) => setNewPositionForm({ ...newPositionForm, department_id: v === 'none' ? '' : v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t('hr.pages.positions.placeholders.selectDepartment')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  {departments?.map((d) => (
                    <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1.5 text-sm">
                {t('hr.pages.employees.weight', 'Вес')}
                <Input
                  type="number"
                  min={0}
                  value={newPositionForm.weight}
                  onChange={(e) => setNewPositionForm({ ...newPositionForm, weight: e.target.value })}
                />
              </label>
              <label className="grid gap-1.5 text-sm">
                {t('hr.pages.employees.grade', 'Грейд')}
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={newPositionForm.grade}
                  onChange={(e) => setNewPositionForm({ ...newPositionForm, grade: e.target.value })}
                />
              </label>
            </div>
            <label className="grid gap-1.5 text-sm">
              {t('hr.pages.employees.description', 'Описание')}
              <Textarea
                value={newPositionForm.description}
                onChange={(e) => setNewPositionForm({ ...newPositionForm, description: e.target.value })}
                rows={2}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              Расширенную настройку прав можно сделать позже на странице <strong>HR → Должности</strong>.
            </p>
            {newPositionError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {newPositionError}
              </div>
            )}
            <div className="flex justify-end gap-2 mt-2">
              <Button variant="outline" onClick={() => setCreatePositionOpen(false)}>
                {t('hr.common.cancel')}
              </Button>
              <Button
                onClick={() => createPositionMutation.mutate()}
                disabled={
                  !newPositionForm.title.trim()
                  || !newPositionForm.department_id
                  || createPositionMutation.isPending
                }
              >
                {createPositionMutation.isPending ? t('hr.common.saving') : t('hr.common.save')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Create User Dialog */}
      <Dialog
        open={createUserOpen}
        onOpenChange={(next) => {
          setCreateUserOpen(next);
          if (!next) setCreatedCredentials(null);
        }}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('hr.pages.employees.createUserTitle')}</DialogTitle>
          </DialogHeader>
          {createdCredentials ? (
            <NewAccountCredentials
              credentials={createdCredentials}
              onDone={() => {
                setCreatedCredentials(null);
                setCreateUserOpen(false);
              }}
            />
          ) : (
          <div className="grid gap-4">
            <label className="grid gap-2 text-sm">
              {t('hr.pages.employees.fields.lastName')}
              <Input
                value={newUserForm.last_name}
                onChange={(e) => setNewUserForm(withSuggestedEmail(
                  { ...newUserForm, last_name: e.target.value }, emailEdited))}
              />
            </label>
            <label className="grid gap-2 text-sm">
              {t('hr.pages.employees.fields.firstName')}
              <Input
                value={newUserForm.first_name}
                onChange={(e) => setNewUserForm(withSuggestedEmail(
                  { ...newUserForm, first_name: e.target.value }, emailEdited))}
              />
            </label>
            <label className="grid gap-2 text-sm">
              {t('hr.pages.employees.fields.patronymic')}
              <Input
                value={newUserForm.patronymic}
                onChange={(e) => setNewUserForm({ ...newUserForm, patronymic: e.target.value })}
              />
            </label>
            <label className="grid gap-2 text-sm">
              {t('hr.pages.employees.fields.email')}
              <Input
                type="email"
                value={newUserForm.email}
                onChange={(e) => {
                  setEmailEdited(true);
                  setNewUserForm({ ...newUserForm, email: e.target.value });
                }}
              />
              <span className="text-xs text-muted-foreground">
                {t('hr.pages.employees.usernameHint', 'Логин будет выведен из email:')}{' '}
                <strong>{derivedUsername(newUserForm.email) || '—'}</strong>
              </span>
            </label>

            {/* Поля пароля тут нет намеренно: его генерирует сервер и
                показывает один раз сразу после создания (NewAccountCredentials
                ниже). Переключателя «сменить при первом входе» нет по той же
                причине — это не состояние галочки, а гарантия: бэкенд
                проставляет флаг сам и не читает его из тела запроса. */}
            <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {t('hr.pages.employees.mustChangePasswordNotice',
                'При первом входе сотрудник обязан будет сменить этот пароль на свой — переданный вами перестанет действовать.')}
            </p>

            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setCreateUserOpen(false)}>
                {t('hr.common.cancel')}
              </Button>
              <Button
                onClick={() => createUserMutation.mutate(newUserForm)}
                disabled={
                  !newUserForm.last_name
                  || !newUserForm.first_name
                  || !newUserForm.email
                  || createUserMutation.isPending
                }
              >
                {createUserMutation.isPending ? t('hr.common.saving') : t('hr.common.save')}
              </Button>
            </div>
            {createUserMutation.isError && (
              <p className="text-red-500 text-sm mt-2">
                {(createUserMutation.error as any)?.response?.data?.detail || t('hr.common.unknownError')}
              </p>
            )}
          </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Диалог префилла обслуживает оба режима: при создании отдаёт
          значения в форму, при правке сам сохраняет отмеченное. */}
      <EmployeePrefillDialog
        open={prefillOpen}
        onOpenChange={setPrefillOpen}
        employeeId={editing?.id ?? null}
        canUseAccountSources={canListUserOptions}
        onApplyToForm={(values) => {
          setForm((prev) => ({
            ...prev,
            last_name: (values.last_name as string) ?? prev.last_name,
            first_name: (values.first_name as string) ?? prev.first_name,
            middle_name: (values.middle_name as string) ?? prev.middle_name,
            email: (values.email as string) ?? prev.email,
            phone: (values.phone as string) ?? prev.phone,
            avatar_url: (values.avatar_url as string) ?? prev.avatar_url,
            notes: (values.bio as string) ?? prev.notes,
            department: values.department_id ? String(values.department_id) : prev.department,
            position: values.position_id ? String(values.position_id) : prev.position,
            user: values.user_id ? String(values.user_id) : prev.user,
          }));
        }}
        onApplied={() => {
          // Карточка уже сохранена сервером. Перечитываем список — форма
          // пересеется из обновлённого `employee`, который придёт пропом,
          // и «Сохранить» не отправит следом устаревшие значения.
          queryClient.invalidateQueries({ queryKey: ['hr-employees'] });
          if (editing) queryClient.invalidateQueries({ queryKey: ['hr-card-t2', editing.id] });
        }}
      />
    </>
  );
}

export default EmployeeFormDialog;
