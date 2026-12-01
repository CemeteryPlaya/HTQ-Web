"""Pydantic-схемы тел запросов домена hr.

Порт services/hr/app/schemas/. Формы ОТВЕТОВ здесь не описываются — они
собираются сериализаторами в apps/hr/services/*, чтобы не плодить второй
слой моделей поверх ORM (как и в остальных перенесённых аппках).
"""
from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from enum import Enum
from typing import Annotated, ClassVar, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    RootModel,
    TypeAdapter,
    field_validator,
    model_validator,
)

from htqweb.date_rules import OrderedDates


class DepartmentCreate(BaseModel):
    """Порт schemas/department.py::DepartmentCreate.

    ``path`` необязателен: если не прислан, сервис генерирует его
    транслитерацией имени (с учётом ``parent_id``).
    """

    name: str = Field(..., max_length=255)
    path: str | None = Field(default=None, max_length=500)
    description: str | None = None
    manager_id: int | None = None
    is_active: bool = True
    parent_id: int | None = None


class DepartmentUpdate(BaseModel):
    """Порт schemas/department.py::DepartmentUpdate — все поля опциональны.

    Исходник применяет патч через ``model_dump(exclude_none=True)``: поле со
    значением ``None`` НЕ затирает существующее. Это ровно PATCH-семантика.
    """

    name: str | None = Field(default=None, max_length=255)
    path: str | None = Field(default=None, max_length=500)
    description: str | None = None
    manager_id: int | None = None
    is_active: bool | None = None


# ── positions — порт services/hr/app/schemas/position.py ────────────────────

ExternalHierarchyLiteral = Literal["inherit", "none"]


class PositionPermissions(BaseModel):
    """Матрица прав, прикреплённая к несистемной должности.

    С задачи 9 блока I «Единая модель прав» ``permissions`` здесь МЕРТВО для
    авторизации кадрового домена — права считает ``apps.hr.rbac`` по узлам
    ``apps.access``, эту форму не читая. Запись через API должностей
    остаётся намеренно (Ruling B, ``apps/hr/tests/test_single_rbac_guards.py``):
    ``permissions`` — единственный оставшийся путь, которым в колонку
    попадают ключи ``contracts.*`` (читает их
    ``apps.hr.interface.user_has_permission`` — контракт с ``apps.contracts``
    до их перехода на узлы ``access``, roadmap §6.4).

    ``hr_level`` (задача 10 блока I.2) СНЯТО с записи: кадровый уровень
    теперь живёт только в ролях ``apps.access`` (``hr-junior…hr-lead``), а
    эта колонка — не второй источник истины для него. Поле намеренно не
    объявлено здесь, а не объявлено с ``ge=...``/запретом: класс не задаёт
    ``model_config`` (``extra`` не выставлен), поэтому у Pydantic v2 это
    означает поведение по умолчанию ``extra="ignore"`` — лишний ключ
    ``hr_level`` в теле запроса молча отбрасывается при парсинге, а не
    роняет запрос 422. Это осознанный выбор (не ``extra="forbid"``): старый
    клиент, ещё шлющий ``hr_level`` (например, закэшированный фронт), не
    ломается — просто значение больше никуда не попадает, включая колонку
    ``Position.permissions``. Ответ API продолжает отдавать ``hr_level`` из
    старых строк — см. ``position_service._serialize_permissions``.
    """

    permissions: list[str] = Field(default_factory=list)


#: Категории личного дела, которые задаются у должности — ровно
#: ``personnel_file.catalog.POSITION_CATEGORIES`` (сверяет
#: ``test_personnel_file_profile.py``).
PositionCategoryLiteral = Literal["mol", "secret", "minors", "medical", "dispensary"]


def _ordered_position_categories(value: list[str] | None) -> list[str] | None:
    """Без повторов и в порядке каталога: список — множество, а не очередь."""
    if value is None:
        return None
    from apps.hr.personnel_file.catalog import POSITION_CATEGORIES
    wanted = set(value)
    return [code for code in POSITION_CATEGORIES if code in wanted]


class PositionCreate(BaseModel):
    title: str = Field(..., max_length=255)
    department_id: int
    grade: int = Field(default=1, ge=1, le=10)
    description: str | None = None
    requirements: dict | None = None
    is_active: bool = True
    weight: int = Field(default=100, ge=0)
    is_manager: bool = False
    external_hierarchy: ExternalHierarchyLiteral = "inherit"
    serves_subsidiaries: bool = False
    # НЕ поле модели: level в БД — кэш, вычисляемый из веса. Здесь это способ
    # выбрать вес («поставь должность на уровень L3»): сервис подбирает
    # свободный вес внутри диапазона порога, а level, как и прежде, приходит
    # из _compute_level. Вес, заданный явно вместе с level, обязан попадать
    # в диапазон этого уровня — иначе 422.
    level: int | None = Field(default=None, ge=1)
    permissions: PositionPermissions | None = None
    # Личное дело: категории, которые должность добавляет делу каждого, кто на
    # ней работает (personnel_file/profile.py).
    personnel_file_categories: list[PositionCategoryLiteral] = Field(default_factory=list)

    @field_validator("personnel_file_categories")
    @classmethod
    def _order_categories(cls, value):
        return _ordered_position_categories(value)


class PositionUpdate(BaseModel):
    """Порт PositionUpdate — все поля опциональны, exclude_none PATCH-семантика
    (как и DepartmentUpdate)."""

    title: str | None = Field(default=None, max_length=255)
    department_id: int | None = None
    grade: int | None = Field(default=None, ge=1, le=10)
    description: str | None = None
    requirements: dict | None = None
    is_active: bool | None = None
    weight: int | None = Field(default=None, ge=0)
    is_manager: bool | None = None
    external_hierarchy: ExternalHierarchyLiteral | None = None
    serves_subsidiaries: bool | None = None
    level: int | None = Field(default=None, ge=1)  # см. PositionCreate.level
    permissions: PositionPermissions | None = None
    # ``None`` — не трогать (exclude_none), ``[]`` — снять все категории.
    personnel_file_categories: list[PositionCategoryLiteral] | None = None

    @field_validator("personnel_file_categories")
    @classmethod
    def _order_categories(cls, value):
        return _ordered_position_categories(value)


class PositionWeightUpdate(BaseModel):
    weight: int = Field(..., ge=0)


class PositionMoveRequest(BaseModel):
    before_position_id: int | None = None
    after_position_id: int | None = None
    target_level: int | None = Field(default=None, ge=1)


class PositionRebalanceRequest(BaseModel):
    level: int | None = Field(default=None, ge=1)


class PositionListQuery(BaseModel):
    """Порт Query(page, limit) роутера — валидация даёт тот же 422, что и
    FastAPI при выходе за границы (страница <1, лимит вне [1, 200])."""

    page: int = Field(default=1, ge=1)
    limit: int = Field(default=20, ge=1, le=200)


class LevelThresholdCreate(BaseModel):
    level_number: int = Field(..., ge=1)
    # Диапазон необязателен: UI просит у HR только номер, название и цвет, а
    # веса подбирает сервис (position_service.next_free_range) по МЕСТУ уровня
    # среди существующих. Переданный явно — работает как раньше, с проверкой
    # на пересечение.
    weight_from: int | None = Field(default=None, ge=0)
    weight_to: int | None = Field(default=None, ge=0)
    label: str | None = Field(default=None, max_length=100)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


class LevelThresholdUpdate(BaseModel):
    weight_from: int | None = Field(default=None, ge=0)
    weight_to: int | None = Field(default=None, ge=0)
    label: str | None = Field(default=None, max_length=100)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


class SubstitutionCreate(OrderedDates):
    substitute_position_id: int
    kind: Literal["primary", "reserve"] = "primary"
    basis: str = Field(..., min_length=1, max_length=255)
    note: str | None = Field(default=None, max_length=255)
    valid_from: date
    valid_to: date | None = None


class SubstitutionUpdate(OrderedDates):
    """Патч через ``exclude_unset``: поле, которого нет в запросе, строку не
    трогает. Но ``substitute_position_id``/``kind``/``basis``/``valid_from``
    — колонки NOT NULL, и явный ``null`` в присланном поле доехал бы до
    ``IntegrityError`` → 500 мимо любой проверки сервиса (он видит только
    ``exclude_unset``, а явный null неотличим от отсутствия поля в питоновском
    ``None``). ``note`` и ``valid_to`` — legitimate ``null`` (снять примечание,
    сделать бессрочным), их проверка не касается."""

    substitute_position_id: int | None = None
    kind: Literal["primary", "reserve"] | None = None
    basis: str | None = Field(default=None, min_length=1, max_length=255)
    note: str | None = Field(default=None, max_length=255)
    valid_from: date | None = None
    valid_to: date | None = None

    @model_validator(mode="after")
    def _no_explicit_null_on_not_null_columns(self):
        for field in ("substitute_position_id", "kind", "basis", "valid_from"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} не может быть null")
        return self


# ── временные исполнители должностей (мастер-план БЗО, B1.1) ────────────────

class ActingAssignmentCreate(OrderedDates):
    position_id: int
    employee_id: int
    date_from: date
    date_to: date
    basis: str = Field(..., min_length=1, max_length=255)


class ActingAssignmentUpdate(OrderedDates):
    """Патч через ``exclude_unset``. Все колонки NOT NULL, поэтому явный
    ``null`` в присланном поле — 422 здесь, а не IntegrityError в БД."""

    position_id: int | None = None
    employee_id: int | None = None
    date_from: date | None = None
    date_to: date | None = None
    basis: str | None = Field(default=None, min_length=1, max_length=255)

    @model_validator(mode="after")
    def _no_explicit_null(self):
        for field in self.model_fields_set:
            if getattr(self, field) is None:
                raise ValueError(f"{field} не может быть null")
        return self


# ── employees — порт services/hr/app/schemas/employee.py ────────────────────
#
# ``status`` — ШЕСТЬ значений контракта (см. models.py::EmployeeStatus
# docstring): active|inactive|terminated|suspended|pending|rejected —
# идентичный regex EmployeeBase.status исходника, не сокращённый список.
_STATUS_PATTERN = r"^(active|inactive|terminated|suspended|pending|rejected)$"


def _strip_name(v):
    """Пробелы по краям ФИО только мешают: точный поиск по фамилии не находит
    человека, и в списках он встаёт не на своё место."""
    return v.strip() if isinstance(v, str) else v


class EmployeeCreate(BaseModel):
    first_name: str = Field(..., max_length=100)
    last_name: str = Field(..., max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    email: str = Field(..., max_length=255)
    phone: str | None = Field(default=None, max_length=20)
    department_id: int
    position_id: int
    hire_date: date
    status: str = Field(default="active", pattern=_STATUS_PATTERN)
    avatar_url: str | None = Field(default=None, max_length=500)
    bio: str | None = None
    user_id: int | None = None
    # Табельный номер (личное дело, этап 3): пустой — не задан.
    personnel_number: str | None = Field(default=None, max_length=32)

    @field_validator("first_name", "last_name", "middle_name", mode="before")
    @classmethod
    def _strip_names(cls, v):
        return _strip_name(v)

    @field_validator("personnel_number", mode="before")
    @classmethod
    def _strip_personnel_number(cls, v):
        return (v.strip() or None) if isinstance(v, str) else v


class EmployeeUpdate(BaseModel):
    """Порт EmployeeUpdate — все поля опциональны, exclude_none PATCH-семантика
    (как и Department/PositionUpdate)."""

    first_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    middle_name: str | None = None
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = None
    department_id: int | None = None
    position_id: int | None = None
    status: str | None = Field(default=None, pattern=_STATUS_PATTERN)
    avatar_url: str | None = None
    bio: str | None = None
    termination_date: date | None = None
    # Табельный номер: ``None`` — не трогать (exclude_none), ``""`` — снять.
    personnel_number: str | None = Field(default=None, max_length=32)

    @field_validator("first_name", "last_name", "middle_name", mode="before")
    @classmethod
    def _strip_names(cls, v):
        return _strip_name(v)

    @field_validator("personnel_number", mode="before")
    @classmethod
    def _strip_personnel_number(cls, v):
        return v.strip() if isinstance(v, str) else v


class EmployeeTransfer(BaseModel):
    department_id: int
    position_id: int | None = None
    effective_date: date | None = None


class HRUserCreateRequest(BaseModel):
    """``POST /employees/users/`` body — порт
    ``services/hr/app/api/v1/employees.py::HRUserCreateRequest``. HR-сторона
    знает только ФИО + email; ``username`` выводится из email, а пароль
    генерируется в ``apps.users.interface.create_user`` и возвращается в
    ответе ОДИН раз (``generated_password``).

    **Поля ``password`` тут нет намеренно, и это решение, а не упущение.**
    Раньше пароль минтился «для себя» и не показывался никому: аккаунт
    заводился, а войти в него было нельзя до админского сброса. Чинить это
    можно было двумя способами — спросить пароль у HR или показать
    сгенерированный. Выбран второй: секрет не проходит через форму и сеть,
    а «первый вход заканчивается сменой» остаётся гарантией сервера, а не
    обещанием клиента.

    Поля ``must_change_password`` тут НЕТ по той же причине. Будь оно в теле
    запроса, гарантия держалась бы на клиенте: любой, кто шлёт запрос
    напрямую, отправил бы ``false``. ``interface.create_user`` проставляет
    ``True`` сам, а лишний ключ pydantic по умолчанию игнорирует — старые
    клиенты не ломаются, но и обойти правило не могут. Админской панели поле
    по-прежнему доступно: там сценарии другие (сервисные учётки, ручной
    сброс).

    ``email`` is a plain ``str`` (not ``EmailStr``) — the source's field is
    plain ``str`` too; the source does its own manual "has an @" check in the
    view (``apps.hr.views._create_user_option`` ports it verbatim) rather
    than relying on pydantic's stricter validator, which also rejects the
    reserved ``.test`` TLD this codebase's tests use throughout."""

    first_name: str = ""
    last_name: str = ""
    patronymic: str = ""
    email: str


class EmployeeListQuery(BaseModel):
    """Порт Query(department_id, status, search, page, limit) роутера —
    page/limit валидируются как PositionListQuery (та же 422-семантика)."""

    department_id: int | None = None
    status: str | None = None
    search: str | None = None
    page: int = Field(default=1, ge=1)
    limit: int = Field(default=20, ge=1, le=200)


# ── префилл сотрудника (перенос уже имеющихся данных) ───────────────────────
#
# Схемы для apps/hr/services/employee_prefill_service.py. Тип источника
# валидируется паттерном, а не Literal, — тем же приёмом, что ``status`` выше
# (``_STATUS_PATTERN``): 422 с внятным сообщением вместо голого
# "Input should be 'user', 'employee' or 'mailbox'".

_SOURCE_TYPE_PATTERN = r"^(user|employee|mailbox)$"


class PrefillSource(BaseModel):
    """Откуда берём данные: учётка, соседняя карточка или почтовый ящик."""

    type: str = Field(..., pattern=_SOURCE_TYPE_PATTERN)
    id: int


class PrefillPreviewRequest(BaseModel):
    """``POST /employees/prefill`` — показать «было → станет», ничего не писать.

    ``employee_id=None`` означает «карточку ещё создают»: сравнивать не с чем,
    все поля вернутся как ``fill``.
    """

    source: PrefillSource
    employee_id: int | None = None


class PrefillApplyRequest(BaseModel):
    """``POST /employees/{id}/prefill/apply`` — записать отмеченные поля.

    ``fields`` — то, что человек оставил отмеченным в предпросмотре. Сервис
    всё равно сверит список с собственным diff: поле, которого в предпросмотре
    не было, в карточку не попадёт (см. докстринг ``apply_prefill``).
    """

    source: PrefillSource
    fields: list[str] = Field(default_factory=list)


class MatchSuggestQuery(BaseModel):
    """``GET /employees/match-suggestions`` — подсказка по мере заполнения.

    Все поля необязательны: форма спрашивает по тому, что уже набрано. Всё
    пустое → пустой ответ (см. ``suggest_matches``), а не выгрузка справочника.
    """

    email: str = ""
    phone: str = ""
    first_name: str = ""
    last_name: str = ""
    patronymic: str = ""
    exclude_employee_id: int | None = None
    limit: int = Field(default=5, ge=1, le=20)


class ImportCandidatesQuery(BaseModel):
    search: str | None = None
    limit: int = Field(default=200, ge=1, le=500)


class BulkImportRequest(BaseModel):
    """``POST /employees/bulk-import`` — карточки пачкой из выбранных учёток.

    Отдел, должность, дата приёма и статус — общие на всю пачку: это ровно
    те поля, которых учётка не знает.
    """

    user_ids: list[int] = Field(..., min_length=1, max_length=200)
    department_id: int
    position_id: int
    hire_date: date
    status: str = Field(default="active", pattern=_STATUS_PATTERN)


# ── org — порт services/hr/app/api/v1/org.py (схемы были inline в роутере) ──

RelationTypeLiteral = Literal["direct", "functional", "project"]
DeletionStrategyLiteral = Literal["block", "reassign_to_parent", "cascade"]


class OrgTreeQuery(BaseModel):
    """Порт Query(root_id, depth, mode, lang) роутера ``GET /org/tree``."""

    root_id: int | None = Field(default=None)
    depth: int = Field(default=5, ge=1, le=10)
    mode: Literal["positions", "employees", "both"] = "positions"
    lang: Literal["ru", "en"] = "ru"


class OrgMatrixQuery(BaseModel):
    """Порт Query(unit_id) роутера ``GET /org/subordination-matrix``."""

    unit_id: int | None = None


class RelationCreate(BaseModel):
    superior_position_id: int
    subordinate_position_id: int
    relation_type: RelationTypeLiteral = "direct"
    effective_from: date | None = None
    effective_to: date | None = None


class OrgSettingUpdate(BaseModel):
    deletion_strategy: DeletionStrategyLiteral


class EmployeeRelationCreate(BaseModel):
    """POST /org/employee-relations — не порт, ново для ручной правки орг-связей."""

    superior_employee_id: int
    subordinate_employee_id: int
    relation_type: RelationTypeLiteral = "direct"
    note: str | None = Field(default=None, max_length=255)


class EmployeeRelationQuery(BaseModel):
    """Query(employee_id, department_id) роутера GET /org/employee-relations."""

    employee_id: int | None = None
    department_id: int | None = None


class SuperiorSet(BaseModel):
    """PUT /org/relations/superior и /org/employee-relations/superior.

    Идемпотентное «у подчинённого ровно один руководитель данного типа».
    Заменяет пару DELETE+POST, которую фронт делал двумя запросами: упавший
    второй оставлял узел вообще без руководителя.

    ``superior_id=None`` (явный null ИЛИ отсутствие поля) — снять
    руководителя этого типа и нового не назначать.
    """

    subordinate_id: int
    superior_id: int | None = None
    relation_type: RelationTypeLiteral = "direct"


class RelationTypeUpdate(BaseModel):
    """PATCH /org/relations/{id} и /org/employee-relations/{id} — смена типа
    существующей связи без пересоздания строки."""

    relation_type: RelationTypeLiteral


class DepartmentManagerSet(BaseModel):
    """PUT /org/departments/{id}/manager.

    ``employee_id=None`` (явный null ИЛИ поле отсутствует) — снять
    руководителя отдела. Отдельная схема/ручка вместо DepartmentUpdate:
    у того PATCH-семантика ``exclude_none``, при которой ``manager_id: null``
    молча игнорируется (см. DepartmentUpdate выше и department_service.py).
    """

    employee_id: int | None = None


# ── рекрутинг от задачи (22.11, apps/hr/recruitment) ───────────────────────
#
# Вакансия рождается из задачи «Подбор сотрудника» (блок заявки проверяет
# ``recruitment/task_bridge.RecruitmentTaskIn``), поэтому схемы создания
# вакансии нет. Старые схемы FastAPI-порта сняты вместе с его ручками: фронт
# под них не работал (422 на «Открыть вакансию»).

VacancyStatusLiteral = Literal["open", "closed", "on_hold"]
ApplicationStatusLiteral = Literal["new", "reviewed", "interview", "offer", "rejected", "hired"]
ApplicationSourceLiteral = Literal["", "hh", "referral", "site", "social", "agency", "other"]

_EMAIL = TypeAdapter(EmailStr)


def _optional_email(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if value:
        _EMAIL.validate_python(value)
    return value


class VacancyListQuery(BaseModel):
    status: Literal["active", "open", "on_hold", "closed", "all"] = "active"
    department_id: int | None = None
    q: str | None = Field(default=None, max_length=100)


class VacancyPatch(BaseModel):
    """Правка вакансии рекрутером; присланное — меняется (``exclude_unset``)."""

    title: str | None = Field(default=None, min_length=1, max_length=255)
    position_id: int | None = None
    department_id: int | None = None
    headcount: int | None = Field(default=None, ge=1, le=100)
    desired_start: date | None = None
    requirements: str | None = Field(default=None, max_length=5000)
    description: str | None = Field(default=None, max_length=5000)


class ApplicationListQuery(BaseModel):
    vacancy_id: int | None = None
    #: этап кандидата или ``active`` — все, кроме отклонённых и принятых.
    status: Literal["active", "new", "reviewed", "interview", "offer", "rejected",
                    "hired"] | None = None
    q: str | None = Field(default=None, max_length=100)


class ApplicationIn(BaseModel):
    """Анкета кандидата, которую заводит рекрутер (решение 22.11)."""

    vacancy_id: int
    last_name: str = Field(..., min_length=1, max_length=100)
    first_name: str = Field(..., min_length=1, max_length=100)
    middle_name: str = Field(default="", max_length=100)
    phone: str = Field(default="", max_length=20)
    email: str = Field(default="", max_length=255)
    source: ApplicationSourceLiteral = ""
    cover_letter: str = Field(default="", max_length=10000)
    notes: str = Field(default="", max_length=10000)
    #: Кандидат дал согласие на обработку персональных данных.
    pd_consent: bool = False

    @field_validator("last_name", "first_name", mode="before")
    @classmethod
    def _strip_names(cls, v):
        return _strip_name(v)

    @field_validator("middle_name", mode="before")
    @classmethod
    def _strip_middle(cls, v):
        return _strip_name(v) or ""

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        return _optional_email(v)


class ApplicationPatch(BaseModel):
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=255)
    source: ApplicationSourceLiteral | None = None
    cover_letter: str | None = Field(default=None, max_length=10000)
    notes: str | None = Field(default=None, max_length=10000)

    @field_validator("last_name", "first_name", "middle_name", mode="before")
    @classmethod
    def _strip_names(cls, v):
        return _strip_name(v)

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        return _optional_email(v)


class ApplicationStageIn(BaseModel):
    """Смена этапа: у «Собеседования» — время и кто проводит, у «Принят» —
    дата выхода, у «Отказа» — причина (``recruitment/pipeline.py``)."""

    status: ApplicationStatusLiteral
    comment: str = Field(default="", max_length=2000)
    interview_at: datetime | None = None
    interview_place: str = Field(default="", max_length=255)
    interviewer_id: int | None = None
    start_date: date | None = None
    rejection_reason: str = Field(default="", max_length=2000)


class ApplicationEmployeeIn(BaseModel):
    employee_id: int


class RecruitmentSettingsIn(BaseModel):
    """PUT частичный: меняются присланные ключи, ``null`` — очистить."""

    department_id: int | None = None
    onboarding_user_id: int | None = None


# ── time-tracking — порт services/hr/app/schemas/time_tracking.py ───────────

class TimeEntryCreate(BaseModel):
    """Порт TimeEntryBase + TimeEntryCreate — валидатор end_after_start
    буквально: end_time <= start_time -> 422 (pydantic ValueError)."""

    employee_id: int
    date: date
    start_time: time
    end_time: time
    break_minutes: int = Field(default=0, ge=0)
    description: str | None = None
    project: str | None = Field(default=None, max_length=255)
    task: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def _end_after_start(self) -> "TimeEntryCreate":
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        return self


class TimeEntryUpdate(BaseModel):
    """Порт TimeEntryUpdate — все поля опциональны, exclude_none PATCH-семантика
    (как и Department/PositionUpdate). Без end_after_start валидатора — как
    и в исходнике (только TimeEntryBase/Create его несут).

    Атрибут ``entry_date`` (не ``date``) с ``alias="date"`` — умышленно, НЕ
    косметика: поле, названное как свой же тип (``date: date | None = None``),
    в сочетании с ``from __future__ import annotations`` (файл целиком под
    postponed evaluation) ловит реальный питоновский капкан — присвоенный
    class-body default ``None`` попадает в пространство имён класса под тем
    же именем ``date`` ДО того, как pydantic лениво вычисляет строковую
    аннотацию ``"date | None"``, и резолвит ``date`` в ``None`` вместо
    импортированного типа (``TypeError: unsupported operand type(s) for |:
    'NoneType' and 'NoneType'`` при первом же обращении к роуту). Обходится
    переименованием python-атрибута при сохранении wire-имени "date" через
    alias — вызывающая сторона обязана дампить с ``by_alias=True``
    (services/time_service.py::update_entry)."""

    model_config = ConfigDict(populate_by_name=True)

    entry_date: date | None = Field(default=None, alias="date")
    start_time: time | None = None
    end_time: time | None = None
    break_minutes: int | None = Field(default=None, ge=0)
    description: str | None = None
    project: str | None = None
    task: str | None = None


class TimeEntryListQuery(BaseModel):
    """Порт Query(page, limit) роутера ``GET /time-tracking/`` и
    ``GET /time-tracking/entries/`` — идентичная page/limit валидация."""

    page: int = Field(default=1, ge=1)
    limit: int = Field(default=20, ge=1, le=200)


class TimeDailyReportQuery(BaseModel):
    """Порт Query(employee_id, date) роутера ``GET /time-tracking/reports/daily``.

    ``date`` опционален (default_factory=date.today в исходнике) — здесь
    ``None`` и подстановка ``timezone.localdate()`` в вьюхе, тот же эффект.

    ``report_date``/``alias="date"`` — та же защита от самозатеняющегося
    поля под postponed evaluation, что и TimeEntryUpdate.entry_date выше."""

    model_config = ConfigDict(populate_by_name=True)

    employee_id: int
    report_date: date | None = Field(default=None, alias="date")


class TimeWeeklyReportQuery(BaseModel):
    employee_id: int
    week_start: date


class TimeMonthlyReportQuery(BaseModel):
    employee_id: int
    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)


# ── staffing — порт services/hr/app/schemas/staffing.py ─────────────────────

class StaffingLineIn(BaseModel):
    """Порт StaffingLineIn — СТРОКОВЫЕ headcount/salary (не float), дефолты
    "1"/"0". Используется И для create (POST), И для update (PUT) — в
    исходнике нет отдельной Update-схемы: PUT всегда ожидает ПОЛНОЕ тело
    (контракт, не баг)."""

    position_id: int
    department_id: int
    grade: int | None = None
    headcount: str = "1"
    salary: str = "0"
    note: str | None = None


class StaffingListQuery(BaseModel):
    """Порт Query(department_id) роутера ``GET /staffing/``."""

    department_id: int | None = None


# ── personnel-history — порт services/hr/app/api/v1/personnel_history.py ───
# (схемы были inline в роутере исходника, как и у org/*)

class PersonnelHistoryIn(BaseModel):
    employee: int
    event_type: str = "other"
    event_date: date
    from_department: int | None = None
    to_department: int | None = None
    from_position: int | None = None
    to_position: int | None = None
    order_number: str = ""
    comment: str = ""


# ── calendar — порт services/hr/app/schemas/calendar.py ─────────────────────
#
# WeekTemplateOut/ShiftPatternOut исходника не переносятся как pydantic-модели
# (как и везде в этом файле — формы ответов собираются сериализаторами в
# apps/hr/services/calendar_service.py: template_out/shift_pattern_out).

_CALENDAR_DAY_TYPES = {"working", "weekend", "holiday", "short"}
_CALENDAR_TMPL_TYPES = {"working", "weekend"}


class WeekDayConfig(BaseModel):
    type: str
    hours: float = Field(ge=0)

    @field_validator("type")
    @classmethod
    def _type_ok(cls, v: str) -> str:
        if v not in _CALENDAR_TMPL_TYPES:
            raise ValueError(f"type must be one of {_CALENDAR_TMPL_TYPES}")
        return v


class WeekTemplateIn(BaseModel):
    name: str = Field(max_length=100)
    days: dict[str, WeekDayConfig]

    @field_validator("days")
    @classmethod
    def _days_ok(cls, v: dict[str, WeekDayConfig]) -> dict[str, WeekDayConfig]:
        if set(v.keys()) != {str(i) for i in range(7)}:
            raise ValueError('days must have keys "0".."6"')
        return v


class CalendarDayIn(BaseModel):
    day_type: str
    norm_hours: float = Field(default=0, ge=0)
    note: str | None = None

    @field_validator("day_type")
    @classmethod
    def _type_ok(cls, v: str) -> str:
        if v not in _CALENDAR_DAY_TYPES:
            raise ValueError(f"day_type must be one of {_CALENDAR_DAY_TYPES}")
        return v


class CalendarImportItem(CalendarDayIn):
    day: date


class CalendarImportBody(RootModel[list[CalendarImportItem]]):
    """Порт ``items: list[CalendarImportItem]`` роутера — тело запроса POST
    /calendar/import ЦЕЛИКОМ является JSON-массивом (не обёрткой-объектом).
    ``RootModel`` — единственный способ отдать это через
    ``htqweb.http.api_view(body=...)``, которое зовёт
    ``body.model_validate_json(...)`` (принимает произвольный BaseModel-
    наследник, включая RootModel)."""


class AssignTemplateIn(BaseModel):
    week_template_id: int | None = None


class ShiftSlot(BaseModel):
    type: str
    hours: float = Field(ge=0)

    @field_validator("type")
    @classmethod
    def _slot_type_ok(cls, v: str) -> str:
        if v not in {"work", "off"}:
            raise ValueError('slot type must be "work" or "off"')
        return v


class ShiftPatternIn(BaseModel):
    name: str = Field(max_length=100)
    slots: list[ShiftSlot] = Field(min_length=1)
    holidays_off: bool = False


class AssignShiftIn(BaseModel):
    shift_pattern_id: int
    anchor_date: date


class EmployeeDayOverrideIn(BaseModel):
    day_type: str
    norm_hours: float = Field(default=0, ge=0)
    note: str | None = None

    @field_validator("day_type")
    @classmethod
    def _ovr_type_ok(cls, v: str) -> str:
        if v not in _CALENDAR_DAY_TYPES:
            raise ValueError(f"day_type must be one of {_CALENDAR_DAY_TYPES}")
        return v


class CalendarWorkingDaysQuery(BaseModel):
    """Порт Query(start, end) роутера ``GET /calendar/working-days``."""

    start: date
    end: date


class CalendarYearQuery(BaseModel):
    """Порт Query(year) роутера ``GET /calendar/``.

    Границы как у ``TimeMonthlyReportQuery.year``: ответ — 365 строк на год, и
    ``year=0``/``year=999999`` роняли бы ``date(year, 1, 1)`` вместо 422.
    """

    year: int = Field(..., ge=2000, le=2100)


class EmployeeCalendarQuery(BaseModel):
    """Порт Query(start, end) роутера ``GET /employees/{id}/calendar``."""

    start: date
    end: date


# ── docs — порт services/hr/app/api/v1/{documents,mongo_documents}.py ───────
#
# DocumentOut/HRDocumentOut (формы ответов) здесь не описываются — как и
# везде в этом файле, их собирают сериализаторы apps/hr/services/
# document_service.py.

class DocumentCreate(BaseModel):
    """Порт schemas/document.py::DocumentBase + DocumentCreate.

    ``metadata_``/``alias="metadata"`` — буквальный порт: исходник называет
    атрибут ``metadata_`` только из-за резервирования ``metadata`` в
    SQLAlchemy ``DeclarativeBase`` (см. models.py::Document docstring); здесь
    это сохранено на уровне wire-контракта (клиент шлёт JSON-ключ
    ``"metadata"``), хотя модель Django поле называет просто ``metadata``.
    """

    employee_id: int
    title: str = Field(..., max_length=255)
    doc_type: str = Field(..., max_length=50)
    file_path: str = Field(..., max_length=500)
    file_size: int = Field(..., gt=0)
    mime_type: str = Field(default="application/octet-stream", max_length=100)
    metadata_: dict | None = Field(default=None, alias="metadata")
    uploaded_by: int

    model_config = {"populate_by_name": True}


class DocumentPatch(BaseModel):
    """Тело ``PATCH /documents/{id}/`` — сверх контракта порта.

    Исходник правку документа не поддерживал (только create/get/delete), но
    фронт всегда показывал диалог редактирования. Редактируем метаданные
    карточки, а не сам файл: ``description`` уезжает в JSONB ``metadata``
    (колонки под него нет), ``title``/``doc_type`` — обычные колонки.
    """

    title: str | None = Field(default=None, max_length=255)
    doc_type: str | None = Field(default=None, max_length=50)
    description: str | None = None


class DocumentListQuery(BaseModel):
    """Порт Query(page, limit) роутера ``GET /documents/``."""

    page: int = Field(default=1, ge=1)
    limit: int = Field(default=20, ge=1, le=200)


# Схемы ex-Mongo документов (HRDocType/HRDocumentCreate/HRDocumentUpdate/
# MongoDocumentListQuery) удалены вместе с маршрутами /mongo-documents/* —
# см. комментарий в views.py.


# ── pmo — порт services/hr/app/api/v1/pmo.py (схемы были inline в роутере) ──

PMOStatusLiteral = Literal["active", "suspended", "closed"]
PMOMembershipTypeLiteral = Literal["permanent", "assigned", "consulting"]


class PMOCreate(BaseModel):
    name: str = Field(..., max_length=200)
    code: str = Field(..., max_length=50)
    description: str | None = None
    head_employee_id: int | None = None
    status: PMOStatusLiteral = "active"


class PMOUpdate(BaseModel):
    """Порт PMOUpdate — все поля опциональны. В отличие от остальных *Update
    схем этого файла, вьюха применяет патч через ``exclude_none`` (буквально
    как исходник роутера: ``body.model_dump(exclude_none=True)``), не
    ``exclude_unset`` — тот же PATCH-контракт, что у Department/Position/…"""

    name: str | None = Field(default=None, max_length=200)
    description: str | None = None
    head_employee_id: int | None = None
    status: PMOStatusLiteral | None = None


class PMOMemberAdd(OrderedDates):
    employee_id: int
    membership_type: PMOMembershipTypeLiteral = "permanent"
    position_in_pmo: str | None = Field(default=None, max_length=200)
    allocation_percent: int = Field(default=100, ge=0, le=100)
    is_primary: bool = False
    from_date: date | None = None
    to_date: date | None = None


class PMOMemberUpdate(OrderedDates):
    """Порт MemberUpdate — все поля опциональны, патч через ``exclude_unset``
    (буквально исходник: ``body.model_dump(exclude_unset=True)``, В ОТЛИЧИЕ
    от MemberAdd/PMOUpdate/остальных *Update схем этого файла, которые
    используют ``exclude_none``) — сервис вызывающая сторона обязана
    вызывать ``model_dump(exclude_unset=True)``, не ``exclude_none``."""

    employee_id: int | None = None
    membership_type: PMOMembershipTypeLiteral | None = None
    position_in_pmo: str | None = Field(default=None, max_length=200)
    allocation_percent: int | None = Field(default=None, ge=0, le=100)
    is_primary: bool | None = None
    from_date: date | None = None
    to_date: date | None = None

    @model_validator(mode="after")
    def _check_dates(self) -> "PMOMemberUpdate":
        if self.from_date and self.to_date and self.to_date < self.from_date:
            raise ValueError("to_date must be >= from_date")
        return self


# ── employee_card — порт services/hr/app/schemas/employee_card.py +
# employee_card_groups.py (Т-2 карточка сотрудника) ─────────────────────────
#
# Секции PATCH /card/t2 сериализуют денежные поля СТРОКОЙ (Decimal -> str) —
# та же форма, что читает EmployeeCardT2Patch исходника; сама валюта/точность
# проверяется сервисом (employee_card_t2_service.upsert), не схемой.

class CardFinancial(BaseModel):
    salary: str | None = None
    bonus: str | None = None
    bank_account: str | None = None


GenderLiteral = Literal["male", "female"]
MaritalStatusLiteral = Literal["single", "married", "divorced", "widowed"]
IdDocKindLiteral = Literal["id_card", "passport", "residence_permit", "stateless", "kandas",
                           "foreign_passport", "refugee"]
CitizenshipKindLiteral = Literal["kz", "foreign", "stateless", "kandas"]


class CardPersonal(BaseModel):
    passport_data: str | None = None
    inn: str | None = None
    birth_date: date | None = None
    birth_place: str | None = Field(default=None, max_length=255)
    citizenship: str | None = Field(default=None, max_length=100)
    # Анкета Т-2 (личное дело, этап 2). Документ, удостоверяющий личность, —
    # реквизитами: бумажную копию хранить нельзя (п. 10 ст. 7 Закона о ПД).
    gender: GenderLiteral | None = None
    marital_status: MaritalStatusLiteral | None = None
    registration_address: str | None = Field(default=None, max_length=1000)
    residence_address: str | None = Field(default=None, max_length=1000)
    id_doc_kind: IdDocKindLiteral | None = None
    id_doc_number: str | None = Field(default=None, max_length=32)
    id_doc_issued_by: str | None = Field(default=None, max_length=255)
    id_doc_issued_at: date | None = None
    id_doc_valid_to: date | None = None
    # Вид гражданства — по нему личное дело подбирает документы иностранца
    # (personnel_file/profile.py); страна — текстом в ``citizenship``.
    citizenship_kind: CitizenshipKindLiteral | None = None

    @model_validator(mode="after")
    def _id_doc_dates_are_ordered(self):
        if (self.id_doc_issued_at and self.id_doc_valid_to
                and self.id_doc_issued_at > self.id_doc_valid_to):
            raise ValueError("Срок действия документа раньше даты его выдачи")
        return self

    @field_validator("birth_date")
    @classmethod
    def _birth_date_not_in_future(cls, value: date | None) -> date | None:
        # По дате рождения личное дело подбирает документы (младше 18 —
        # согласие родителя), поэтому опечатку в год вперёд не пропускаем.
        from django.utils import timezone

        if value and value > timezone.localdate():
            raise ValueError("Дата рождения не может быть в будущем")
        return value


class EmployeeCardT2Patch(BaseModel):
    financial: CardFinancial | None = None
    personal: CardPersonal | None = None


# ── приказ о приёме при создании карточки (волна 3, п.17, спека §2.3) ───────

class HireOrderLink(BaseModel):
    """Связать карточку с приказом, заведённым раньше на кандидата."""

    model_config = ConfigDict(extra="forbid")

    link_id: int


class HireOrderCreate(BaseModel):
    """Завести новый приказ о приёме (так же ведёт себя отсутствие выбора)."""

    model_config = ConfigDict(extra="forbid")

    create: Literal[True]


#: Ровно одно из двух: ``{link_id}`` или ``{create: true}``; ``{}``, оба ключа,
#: ``{create: false}`` и лишний ключ — 422.
HireOrderChoice = HireOrderLink | HireOrderCreate


class EmployeeCreateRequest(EmployeeCreate):
    """Тело ``POST /employees/`` — колонки Employee + опциональный блок Т-2.

    Отдельная схема, а не поле в ``EmployeeCreate``: сервис
    ``employee_service.create_employee`` разворачивает схему в
    ``Employee.objects.create(**data.model_dump())``, и лишний ключ там
    фатален. Вьюха пересобирает чистый ``EmployeeCreate`` перед вызовом
    сервиса.
    """

    card_t2: EmployeeCardT2Patch | None = None
    # Волна 3, п.16: удалить черновик автора вместе с успешной карточкой — в
    # той же транзакции (``views._create_employee``). Без флага черновик цел:
    # создание из рекрутинга (с ``prefill``) чужой незаконченный ввод не трогает.
    discard_draft: bool = False
    # Волна 3, п.17: приказ о приёме новой карточки. ``None`` — то же, что
    # ``{create: true}``; у статуса ``terminated`` приказа нет вовсе.
    hire_order: HireOrderChoice | None = None


# ── черновик нового сотрудника (волна 3, п.16, спека §2.2) ───────────────────
#
# Пределы щедрее колонок: незаконченный ввод не должен ронять автосохранение
# (лишнее отобьёт создание), и с запасом меньше предела тела 256 КиБ —
# 12 × 500 + 10000 + 18 × 2000 символов, не больше 4 байт каждый в UTF-8.
# Значения не проверяются как деньги и даты: черновик бывает незаконченным.

_DRAFT_FIELD = 500
_DRAFT_NOTES = 10000
_DRAFT_SECTION_FIELD = 2000

_DraftText = Annotated[str | None, Field(max_length=_DRAFT_FIELD)]
_DraftSectionText = Annotated[str | None, Field(max_length=_DRAFT_SECTION_FIELD)]


class EmployeeDraftForm(BaseModel):
    """Поля формы мастера — белый список; пароль новой учётки сюда не входит."""

    model_config = ConfigDict(extra="forbid")

    user: _DraftText = None
    last_name: _DraftText = None
    first_name: _DraftText = None
    middle_name: _DraftText = None
    email: _DraftText = None
    phone: _DraftText = None
    department: _DraftText = None
    position: _DraftText = None
    date_hired: _DraftText = None
    status: _DraftText = None
    notes: str | None = Field(default=None, max_length=_DRAFT_NOTES)
    avatar_url: _DraftText = None
    personnel_number: _DraftText = None


class EmployeeDraftFinancial(BaseModel):
    """Секция «Финансы» Т-2 — ровно поля ``employee_card_t2_service._SECTIONS``
    (сторож ``test_draft_sections_mirror_card_t2``)."""

    model_config = ConfigDict(extra="forbid")

    salary: _DraftSectionText = None
    bonus: _DraftSectionText = None
    bank_account: _DraftSectionText = None


class EmployeeDraftPersonal(BaseModel):
    """Секция «Личные данные» Т-2 — ровно поля ``_SECTIONS``."""

    model_config = ConfigDict(extra="forbid")

    passport_data: _DraftSectionText = None
    inn: _DraftSectionText = None
    birth_date: _DraftSectionText = None
    birth_place: _DraftSectionText = None
    citizenship: _DraftSectionText = None
    gender: _DraftSectionText = None
    marital_status: _DraftSectionText = None
    registration_address: _DraftSectionText = None
    residence_address: _DraftSectionText = None
    id_doc_kind: _DraftSectionText = None
    id_doc_number: _DraftSectionText = None
    id_doc_issued_by: _DraftSectionText = None
    id_doc_issued_at: _DraftSectionText = None
    id_doc_valid_to: _DraftSectionText = None
    citizenship_kind: _DraftSectionText = None


class EmployeeDraftCardT2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    financial: EmployeeDraftFinancial | None = None
    personal: EmployeeDraftPersonal | None = None


class EmployeeDraftData(BaseModel):
    model_config = ConfigDict(extra="forbid")

    form: EmployeeDraftForm
    card_t2: EmployeeDraftCardT2 | None = None


class EmployeeDraftIn(BaseModel):
    """Тело ``PUT /employees/draft``: ``data`` заменяет прежнее целиком."""

    model_config = ConfigDict(extra="forbid")

    #: Канонический номер шага мастера: 1 учётная запись, 2 ФИО и контакты,
    #: 3 отдел и должность, 4 приём, 5 финансы, 6 личные данные Т-2,
    #: 7 проверка — не зависит от того, какие шаги видны автору.
    step: int = Field(ge=1, le=7)
    data: EmployeeDraftData


class EmployeeUpdateRequest(EmployeeUpdate):
    """Тело ``PUT|PATCH /employees/{id}/`` — то же для правки."""

    card_t2: EmployeeCardT2Patch | None = None


class EducationItem(BaseModel):
    institution: str = ""
    degree: str = ""
    field: str = ""
    year_from: int | None = None
    year_to: int | None = None
    # Личное дело, этап 2 (раздел «Образование» Т-2): уровень (высшее, ТиПО,
    # среднее…), квалификация по документу и сам документ (диплом, серия, №).
    kind: str = ""
    qualification: str = ""
    document: str = ""


class TrainingItem(OrderedDates):
    """Повышение квалификации, переподготовка, обучение за счёт работодателя
    (раздел Т-2; копии сертификатов — пункт ``pf_training`` личного дела)."""

    course: str = ""
    organization: str = ""
    date_from: date | None = None
    date_to: date | None = None
    document: str = ""


class ExperienceItem(BaseModel):
    org: str = ""
    position: str = ""
    date_from: date | None = None
    date_to: date | None = None
    note: str = ""


class RelativeItem(BaseModel):
    relation: str = ""
    full_name: str = ""
    birth_date: date | None = None
    note: str = ""


class EmployeeGroupsIn(BaseModel):
    """Порт схемы ``EmployeeGroups`` исходника (``employee_card_groups.py``).

    Переименовано в ``EmployeeGroupsIn`` (не ``EmployeeGroups``) только чтобы
    не тенить уже существующую ``apps.hr.models.EmployeeGroups`` (JSONB-
    модель под-модуля docs) — тело схемы идентично исходнику 1:1.

    ``trainings`` с этапа C учёта (22.11) анкета не пишет: обучение ведётся
    моделью ``Training`` (``employees/<id>/trainings``). Поле осталось, чтобы
    закэшированный старый экран, приславший непустой список, получил 409 с
    объяснением, а не молча потерял введённое.
    """

    education: list[EducationItem] = []
    experience: list[ExperienceItem] = []
    relatives: list[RelativeItem] = []
    trainings: list[TrainingItem] = []


class TrainingIn(OrderedDates):
    """``POST employees/<id>/trainings``: деньги (``cost``, ``payer``,
    ``company_share``, ``payment``, ``bpp_invoice_number``) — только держателю
    права «Зарплата и премия»."""

    course: str = Field(min_length=1, max_length=255)
    organization: str = Field("", max_length=255)
    date_from: date | None = None
    date_to: date | None = None
    document: str = Field("", max_length=255)
    note: str = Field("", max_length=2000)
    cost: Decimal | None = Field(None, ge=0, max_digits=14, decimal_places=2)
    payer: Literal["company", "employee", "shared"] | None = None
    company_share: Decimal | None = Field(None, ge=0, le=100, max_digits=5, decimal_places=2)
    payment: Literal["none", "invoice", "accountable", "reimbursement"] | None = None
    bpp_invoice_number: str | None = Field(None, max_length=32)
    agreement_number: str = Field("", max_length=64)
    agreement_date: date | None = None
    workoff_from: date | None = None
    workoff_to: date | None = None
    refund_rule: Literal["pro_rata", "none"] | None = None


class TrainingPatch(OrderedDates):
    """``PATCH employees/<id>/trainings/<tid>``: частичная правка (``null`` у
    даты или суммы — очистить)."""

    course: str | None = Field(None, min_length=1, max_length=255)
    organization: str | None = Field(None, max_length=255)
    date_from: date | None = None
    date_to: date | None = None
    document: str | None = Field(None, max_length=255)
    note: str | None = Field(None, max_length=2000)
    cost: Decimal | None = Field(None, ge=0, max_digits=14, decimal_places=2)
    payer: Literal["company", "employee", "shared"] | None = None
    company_share: Decimal | None = Field(None, ge=0, le=100, max_digits=5, decimal_places=2)
    payment: Literal["none", "invoice", "accountable", "reimbursement"] | None = None
    bpp_invoice_number: str | None = Field(None, max_length=32)
    agreement_number: str | None = Field(None, max_length=64)
    agreement_date: date | None = None
    workoff_from: date | None = None
    workoff_to: date | None = None
    refund_rule: Literal["pro_rata", "none"] | None = None


class TrainingPayrollIn(BaseModel):
    """``POST employees/<id>/trainings/<tid>/payroll``: возмещение работнику или
    удержание при увольнении — за месяц ``ГГГГ-ММ``."""

    purpose: Literal["reimbursement", "refund"]
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")


# ── Личное дело (apps/hr/personnel_file) ────────────────────────────────────
# PATCH-семантика: сервис берёт ``model_dump(exclude_unset=True)``, поэтому
# явный ``null`` очищает поле (номер дела), а отсутствующий ключ его не трогает.

class PersonnelFilePatch(BaseModel):
    number: str | None = Field(default=None, max_length=64)
    opened_at: date | None = None
    categories: list[str] | None = None
    #: ``{код пункта-отметки: дата | null}``; ``null`` снимает отметку.
    marks: dict[str, date | None] | None = None
    note: str | None = Field(default=None, max_length=2000)


class PersonnelFileEntryPatch(BaseModel):
    #: Заголовок документа в описи; пусто — название пункта перечня.
    title: str | None = Field(default=None, max_length=500)
    doc_date: date | None = None
    doc_number: str | None = Field(default=None, max_length=128)
    sheets: int | None = Field(default=None, ge=1, le=10000)
    #: Изъят перед сдачей в архив (только документы временного хранения);
    #: ``null`` — вернуть в дело.
    extracted_at: date | None = None


class PersonnelFileSettingsIn(BaseModel):
    """``PUT personnel-file/settings``. ``None`` у поля — не трогать его."""

    optional_items: list[str] | None = None
    #: Индекс дел «Личные дела» по номенклатуре дел компании (обложка, опись).
    nomenclature_index: str | None = Field(default=None, max_length=32)
    #: Подразделение, которое ведёт личные дела (обложка).
    keeper_unit: str | None = Field(default=None, max_length=255)


class PersonnelFileActionIn(BaseModel):
    """Тело действий с делом (закрыть, передать в архив, изъять временные
    документы): дата действия, по умолчанию — дата увольнения для закрытия и
    сегодня для остальных."""

    on: date | None = None


class MilitaryRecordIn(BaseModel):
    """Тело ``PUT /employees/{id}/military`` — раздел целиком (PUT, не PATCH:
    форма шлёт все поля, пустая строка — «не заполнено»)."""

    status: Literal["liable", "conscript", "not_liable"] = "not_liable"
    reserve_category: str = Field(default="", max_length=16)
    rank: str = Field(default="", max_length=64)
    composition: str = Field(default="", max_length=64)
    specialty_code: str = Field(default="", max_length=32)
    fitness: str = Field(default="", max_length=32)
    commissariat: str = Field(default="", max_length=255)
    special_registration: str = Field(default="", max_length=255)
    document: str = Field(default="", max_length=255)
    removed_at: date | None = None
    removal_reason: str = Field(default="", max_length=255)


# ── Трудовой договор и ЕСУТД (личное дело, этап 3) ──────────────────────────
#
# Коды — ``apps.hr.models.ContractKind/EmploymentType/WorkMode/AmendmentKind``.
# Остальные правила (срочному — дата окончания, бессрочному — нет, отметка
# ЕСУТД не в будущем…) проверяет сервис ``personnel_file/contracts.py`` на
# слитой строке: в PATCH видна только половина пары.

ContractKindLiteral = Literal["indefinite", "fixed_term", "specific_work", "replacement",
                              "seasonal"]
EmploymentTypeLiteral = Literal["main", "internal_part_time", "external_part_time"]
WorkModeLiteral = Literal["on_site", "remote", "combined"]
AmendmentKindLiteral = Literal["change", "extension", "reinstatement"]


class EmploymentContractIn(OrderedDates):
    number: str = Field(default="", max_length=64)
    signed_at: date
    start_date: date
    kind: ContractKindLiteral = "indefinite"
    end_date: date | None = None
    # Испытательный срок — до 3 месяцев, у руководителей до 6 (ст. 36 ТК РК).
    probation_months: int | None = Field(default=None, ge=0, le=6)
    employment_type: EmploymentTypeLiteral = "main"
    work_mode: WorkModeLiteral = "on_site"
    esutd_registered_at: date | None = None


class EmploymentContractPatch(OrderedDates):
    """PATCH договора: присланный ключ — менять (``null`` — очистить)."""

    number: str | None = Field(default=None, max_length=64)
    signed_at: date | None = None
    start_date: date | None = None
    kind: ContractKindLiteral | None = None
    end_date: date | None = None
    probation_months: int | None = Field(default=None, ge=0, le=6)
    employment_type: EmploymentTypeLiteral | None = None
    work_mode: WorkModeLiteral | None = None
    esutd_registered_at: date | None = None
    terminated_at: date | None = None
    termination_basis: str | None = Field(default=None, max_length=255)
    esutd_termination_registered_at: date | None = None

    @model_validator(mode="after")
    def _required_stay_set(self):
        # Дату подписания и начала работы очистить нельзя — у договора они есть всегда.
        for name in ("signed_at", "start_date", "kind", "employment_type", "work_mode"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"Поле {name} нельзя очистить")
        return self


class ContractAmendmentIn(BaseModel):
    number: str = Field(default="", max_length=64)
    signed_at: date
    effective_date: date | None = None
    kind: AmendmentKindLiteral = "change"
    subject: str = Field(default="", max_length=2000)
    new_end_date: date | None = None
    esutd_registered_at: date | None = None


class ContractAmendmentPatch(BaseModel):
    number: str | None = Field(default=None, max_length=64)
    signed_at: date | None = None
    effective_date: date | None = None
    kind: AmendmentKindLiteral | None = None
    subject: str | None = Field(default=None, max_length=2000)
    new_end_date: date | None = None
    esutd_registered_at: date | None = None

    @model_validator(mode="after")
    def _required_stay_set(self):
        for name in ("signed_at", "kind"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"Поле {name} нельзя очистить")
        return self


# ── Кадровые документы (личное дело, этап 4) ────────────────────────────────
#
# Разбор тела — в общих вьюхах ``hr_docs_*`` по типу документа
# (``services/hr_documents_service.py``); PATCH — частичный: присланный ключ
# менять, ``null`` у обязательного поля — 422 (``KEEP``).

PersonnelOrderKindLiteral = Literal["hire", "dismiss", "transfer"]
BonusKindLiteral = Literal["kpi", "one_time", "annual"]
ReprimandSeverityLiteral = Literal["remark", "reprimand", "severe"]
AwardKindLiteral = Literal["gratitude", "certificate", "gift", "state_award", "honorary_title",
                           "academic_degree"]
LeaveKindLiteral = Literal["annual", "unpaid", "sick", "study", "parental"]
Money = Annotated[Decimal, Field(max_digits=12, decimal_places=2)]


class _PatchKeep(BaseModel):
    """PATCH: обязательные поля документа очистить (``null``) нельзя."""

    KEEP: ClassVar[tuple[str, ...]] = ()

    @model_validator(mode="after")
    def _keep_required(self):
        for name in self.KEEP:
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"Поле {name} нельзя очистить")
        return self


class PersonnelOrderIn(BaseModel):
    kind: PersonnelOrderKindLiteral = "hire"
    employee_id: int | None = None
    candidate_name: str = Field(default="", max_length=255)
    position_id: int
    department_id: int
    target_company_slug: str | None = Field(default=None, max_length=63)
    effective_date: date
    salary: Money | None = Field(default=None, ge=0)
    basis: str = Field(default="", max_length=255)
    comment: str = Field(default="", max_length=5000)


class PersonnelOrderPatch(_PatchKeep):
    KEEP = ("kind", "position_id", "department_id", "effective_date")

    kind: PersonnelOrderKindLiteral | None = None
    employee_id: int | None = None
    candidate_name: str | None = Field(default=None, max_length=255)
    position_id: int | None = None
    department_id: int | None = None
    target_company_slug: str | None = Field(default=None, max_length=63)
    effective_date: date | None = None
    salary: Money | None = Field(default=None, ge=0)
    basis: str | None = Field(default=None, max_length=255)
    comment: str | None = Field(default=None, max_length=5000)


class BonusIn(BaseModel):
    employee_id: int
    kind: BonusKindLiteral = "one_time"
    amount: Money = Field(gt=0)
    period: str = Field(default="", max_length=32)
    basis: str = Field(default="", max_length=255)
    comment: str = Field(default="", max_length=5000)


class BonusPatch(_PatchKeep):
    KEEP = ("employee_id", "kind", "amount")

    employee_id: int | None = None
    kind: BonusKindLiteral | None = None
    amount: Money | None = Field(default=None, gt=0)
    period: str | None = Field(default=None, max_length=32)
    basis: str | None = Field(default=None, max_length=255)
    comment: str | None = Field(default=None, max_length=5000)


class ReprimandIn(BaseModel):
    employee_id: int
    severity: ReprimandSeverityLiteral = "remark"
    event_date: date
    reason: str = Field(min_length=1, max_length=5000)
    basis: str = Field(default="", max_length=255)


class ReprimandPatch(_PatchKeep):
    KEEP = ("employee_id", "severity", "event_date", "reason")

    employee_id: int | None = None
    severity: ReprimandSeverityLiteral | None = None
    event_date: date | None = None
    reason: str | None = Field(default=None, max_length=5000)
    basis: str | None = Field(default=None, max_length=255)


class AwardIn(BaseModel):
    employee_id: int
    kind: AwardKindLiteral = "gratitude"
    title: str = Field(default="", max_length=255)
    awarded_at: date
    basis: str = Field(default="", max_length=255)
    note: str = Field(default="", max_length=5000)


class AwardPatch(_PatchKeep):
    KEEP = ("employee_id", "kind", "awarded_at")

    employee_id: int | None = None
    kind: AwardKindLiteral | None = None
    title: str | None = Field(default=None, max_length=255)
    awarded_at: date | None = None
    basis: str | None = Field(default=None, max_length=255)
    note: str | None = Field(default=None, max_length=5000)


class LeaveRequestIn(OrderedDates):
    employee_id: int
    kind: LeaveKindLiteral = "annual"
    date_from: date
    date_to: date
    basis: str = Field(default="", max_length=255)
    comment: str = Field(default="", max_length=5000)


class LeaveRequestPatch(OrderedDates, _PatchKeep):
    KEEP = ("employee_id", "kind", "date_from", "date_to")

    employee_id: int | None = None
    kind: LeaveKindLiteral | None = None
    date_from: date | None = None
    date_to: date | None = None
    basis: str | None = Field(default=None, max_length=255)
    comment: str | None = Field(default=None, max_length=5000)


class BusinessTripIn(OrderedDates):
    employee_id: int
    destination: str = Field(min_length=1, max_length=255)
    country: str = Field(default="", pattern=r"^[A-Za-z]{0,2}$")
    purpose: str = Field(default="", max_length=255)
    date_from: date
    date_to: date
    estimated_cost: Money = Field(default=Decimal("0"), ge=0)
    basis: str = Field(default="", max_length=255)


class BusinessTripPatch(OrderedDates, _PatchKeep):
    KEEP = ("employee_id", "destination", "date_from", "date_to")

    employee_id: int | None = None
    destination: str | None = Field(default=None, max_length=255)
    country: str | None = Field(default=None, pattern=r"^[A-Za-z]{0,2}$")
    purpose: str | None = Field(default=None, max_length=255)
    date_from: date | None = None
    date_to: date | None = None
    estimated_cost: Money | None = Field(default=None, ge=0)
    basis: str | None = Field(default=None, max_length=255)


class VacationScheduleIn(BaseModel):
    year: int = Field(ge=2000, le=2100)
    basis: str = Field(default="", max_length=255)
    comment: str = Field(default="", max_length=5000)


class VacationSchedulePatch(_PatchKeep):
    KEEP = ("year",)

    year: int | None = Field(default=None, ge=2000, le=2100)
    basis: str | None = Field(default=None, max_length=255)
    comment: str | None = Field(default=None, max_length=5000)


class VacationScheduleLineIn(OrderedDates):
    employee_id: int
    date_from: date
    date_to: date


class VacationScheduleLinePatch(OrderedDates, _PatchKeep):
    KEEP = ("employee_id", "date_from", "date_to")

    employee_id: int | None = None
    date_from: date | None = None
    date_to: date | None = None


# ── учёт кадровых документов: отбор, регистрация, журналы (запрос ФД) ───────

RegistrationJournalLiteral = Literal["personnel", "leave", "trip", "incentive", "discipline"]


class HrDocListQuery(OrderedDates):
    """Отбор реестра ``GET <doc>`` и выгрузки ``<doc>/export.xlsx``.
    ``date_from``/``date_to`` — по главной дате типа; ``state=draft`` —
    черновик и «на доработке», как вкладка экрана."""

    employee_id: int | None = Field(None, ge=1)
    department_id: int | None = Field(None, ge=1)
    date_from: date | None = None
    date_to: date | None = None
    kind: str | None = Field(None, max_length=32)
    state: Literal["draft", "pending", "approved", "rejected", "rework"] | None = None
    registered: Literal["yes", "no"] | None = None
    q: str | None = Field(None, max_length=200)
    #: Бухгалтерия («Начисления»): не передан, ждёт начисления, начислено.
    payroll: Literal["none", "handed", "accrued"] | None = None


class HrDocPayrollIn(BaseModel):
    """``POST <doc>/<id>/payroll``: месяц начисления ``ГГГГ-ММ``."""

    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")


class HrDocRegisterIn(BaseModel):
    """``POST <doc>/<id>/register``: дата и номер вручную — только руководителю
    кадровой службы (прошлая дата, перенос бумажного журнала)."""

    reg_date: date | None = None
    seq: int | None = Field(None, ge=1, le=999_999)


class HrDocAnnulIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class JournalStartIn(BaseModel):
    """Последний номер, выданный на бумаге в этом году до запуска системы."""

    year: int = Field(ge=2000, le=2100)
    number: int = Field(ge=0, le=999_999)


class JournalSettingIn(BaseModel):
    #: Пусто — вернуть индекс по умолчанию.
    index: str | None = Field(None, max_length=8, pattern=r"^[0-9A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі/.\-]*$")
    title: str | None = Field(None, max_length=255)
    start: JournalStartIn | None = None


class HrDocsSettingsIn(BaseModel):
    journals: dict[RegistrationJournalLiteral, JournalSettingIn] = {}
    #: Бухгалтерия принимает только зарегистрированные документы; ``None`` —
    #: не трогать.
    payroll_requires_registration: bool | None = None


class RegistrationJournalQuery(BaseModel):
    journal: RegistrationJournalLiteral
    year: int | None = Field(None, ge=2000, le=2100)


# ═══════════════════════════════════════════════════════════════════════════
#  final: share_links + department_files + audit + internal — порт
#  services/hr/app/schemas/{shareable_link (inline в роутере),
#  department_file}.py + query-параметры audit.py/internal.py.
# ═══════════════════════════════════════════════════════════════════════════

ShareLinkTypeLiteral = Literal["one_time", "time_limited", "permanent_with_expiry"]
ShareLinkLanguageLiteral = Literal["ru", "en"]
ShareLinkTargetTypeLiteral = Literal["org", "employee"]


class ShareLinkCreate(BaseModel):
    """Порт ``share_links.py::LinkCreate`` (схема объявлена inline в роутере
    исходника, не в отдельном schemas-модуле — сюда переносится буквально)."""

    label: str | None = Field(default=None, max_length=200)
    viewer_label: str | None = Field(default=None, max_length=64)
    watermark_text: str | None = Field(default=None, max_length=128)
    max_level: int = Field(default=3, ge=1, le=10)
    default_language: ShareLinkLanguageLiteral = "ru"
    visible_units: list[int] | None = None
    link_type: ShareLinkTypeLiteral = "one_time"
    expires_at: datetime | None = None
    # target_type='employee' требует target_employee_id (проверка в сервисе —
    # схема сама по себе не может выразить conditional-required буквально
    # как исходник, который тоже проверяет это в роутере, не в pydantic).
    target_type: ShareLinkTargetTypeLiteral = "org"
    target_employee_id: int | None = None


class DepartmentFileFolderCreate(BaseModel):
    """Порт schemas/department_file.py::DepartmentFileFolderCreate."""

    department: int = Field(..., ge=1)
    name: str = Field(..., min_length=1, max_length=255)


class DepartmentQuery(BaseModel):
    """Query-параметр ``department`` — GET /department-file-folders/."""

    department: int = Field(..., ge=1)


class DepartmentFileListQuery(BaseModel):
    """Query-параметры GET /department-files/."""

    folder: int = Field(..., ge=1)
    file_folder: int | None = Field(default=None, ge=1)
    root_only: bool = False


class DepartmentFileSearchQuery(BaseModel):
    """Query-параметры GET /department-files/search/."""

    q: str = Field(..., min_length=1)
    limit: int = Field(default=20, ge=1, le=100)


class DepartmentFilePatch(BaseModel):
    """Тело PATCH /department-files/{id}/ — правка описания (волна 2, R2.2).

    Только ``description``: переименование и перенос между папками вне
    объёма, поэтому лишний ключ — 422, а не молчаливый пропуск."""

    model_config = ConfigDict(extra="forbid")

    description: str = Field(..., max_length=2000)


class DepartmentFileShareCreate(BaseModel):
    """Тело POST /department-files/{id}/shares (волна 2, R2.3а, спека §2.3).

    ``kind="user"`` — ``user_ids`` (1…50, дубли схлопывает сервис);
    ``kind="link"`` — ``audience`` и, для ``anyone``, ``confirm_external``.
    Поле чужого вида — 422: молча отброшенное ``audience`` у выдачи
    сотруднику скрыло бы ошибку клиента."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["user", "link"]
    user_ids: list[int] | None = None
    audience: Literal["members", "anyone"] | None = None
    expires_in_days: int = Field(default=7, ge=1, le=90)
    confirm_external: bool | None = None

    @model_validator(mode="after")
    def _fields_match_kind(self):
        if self.kind == "user":
            if self.user_ids is None:
                raise ValueError("user_ids is required for kind='user'")
            if self.audience is not None or self.confirm_external is not None:
                raise ValueError("audience/confirm_external are only for kind='link'")
        else:
            if self.audience is None:
                raise ValueError("audience is required for kind='link'")
            if self.user_ids is not None:
                raise ValueError("user_ids is only for kind='user'")
        return self


class AuditLogQuery(BaseModel):
    """Query-параметры GET /logs/ (порт audit.py — Query-параметры роутера)."""

    entity_type: str | None = None
    entity_id: int | None = None
    page: int = Field(default=1, ge=1)
    limit: int = Field(default=50, ge=1, le=500)


# ── сверка идентичности Сотрудник ↔ Аккаунт ─────────────────────────────────

class IdentityDecideRequest(BaseModel):
    """Решение подтверждающего: по строке на каждое поле заявки.

    Словарь, а не список: решение адресуется полю, и словарь делает
    невозможным два противоречивых решения по одному полю в одном теле.
    """

    decisions: dict[str, Literal["apply", "reject"]]
    note: str | None = None


class IdentityApproverRequest(BaseModel):
    """Назначение подтверждающего. ``None`` — снять назначение и вернуться к
    руководителю отдела (спека §6.2)."""

    user_id: int | None = None


# ── сводка по группе (блок H) — GET /holding/headcount ──────────────────────

class HoldingCompanyRow(BaseModel):
    """Одна строка сводки — действующая компания группы.

    Форма — 1:1 с ``apps.hr.services.holding_service.headcount_by_company()``
    плюс ``company_name`` из реестра (сервис отдаёт только слаг, имена не его
    забота)."""

    company_slug: str
    company_name: str
    employees_active: int
    employees_total: int
    departments_active: int
    positions_active: int
    staffing_headcount: float
    staffing_payroll_fund: float


class HoldingTotals(BaseModel):
    """Сумма строк сводки. Только те поля, что осмысленно складывать —
    ``departments_active``/``positions_active`` каждой компании про свою
    структуру, а не про группу, поэтому в totals их нет."""

    employees_active: int
    employees_total: int
    staffing_headcount: float
    staffing_payroll_fund: float


class HoldingHeadcountOut(BaseModel):
    companies: list[HoldingCompanyRow]
    totals: HoldingTotals
