"""Модели домена hr — порт services/hr/app/models/.

План и решения: docs/plans/2026-07-20-hr-domain.md

Имена таблиц — дефолтные Django (решение D2): hr_department, hr_position, …
Старые имена (hr_departments, …) живут только в карте ETL фазы 10.
"""

import uuid

from django.db import models
from django.db.models.functions import Now


class HrBase(models.Model):
    """Порт services/hr/app/models/base.py::BaseModel.

    created_at/updated_at — NOT NULL с СЕРВЕРНЫМ дефолтом (в исходнике
    server_default=func.now()). db_default обязателен: без него вставка мимо
    ORM (ETL, raw SQL) упадёт на NOT NULL — именно так в фазе 1 потеряли
    19 серверных дефолтов. auto_now воспроизводит onupdate=func.now().
    """

    created_at = models.DateTimeField(db_default=Now())
    updated_at = models.DateTimeField(db_default=Now(), auto_now=True)

    class Meta:
        abstract = True


class UnitType(models.TextChoices):
    DEPARTMENT = "department", "Отдел"
    DIVISION = "division", "Управление"
    GROUP = "group", "Группа"
    # Оргструктура группы (10.09.2026): три дирекции головной компании.
    DIRECTORATE = "directorate", "Дирекция"


class ExternalHierarchy(models.TextChoices):
    """Участвует ли руководящая должность во ВНЕШНЕЙ иерархии.

    Внешняя иерархия не хранится и не редактируется — она выводится из дерева
    владения компаниями (``companies.Company.parent``): сотрудник вышестоящей
    компании является начальником сотрудников нижестоящих. Хранить её отдельной
    таблицей нельзя — два источника правды о подчинении разъедутся при первой
    же реорганизации, причём молча.

    Поле отвечает на единственный вопрос, который деревом не выводится:
    командует ли ЭТА руководящая должность нижестоящими компаниями. Главный
    бухгалтер холдинга руководит своим отделом и никем в дочерних — это
    выбирается, а не следует из факта руководства.
    """

    INHERIT = "inherit", "Участвует"
    NONE = "none", "Не участвует"


class EmployeeStatus(models.TextChoices):
    """Полный набор из КОНТРАКТА API, а не из комментария к модели.

    services/hr/app/models/employee.py комментирует поле как
    ``active | inactive | terminated``, но реальный контракт —
    ``schemas/employee.py::EmployeeBase.status`` с
    ``pattern="^(active|inactive|terminated|suspended|pending|rejected)$"``:
    клиент вправе прислать все шесть, и колонка (String(20) без constraint)
    их принимает. Сузить список здесь — значит соврать в админке и сломать
    любую будущую валидацию, поэтому переносим контрактный набор целиком.
    """

    ACTIVE = "active", "Работает"
    INACTIVE = "inactive", "Неактивен"
    TERMINATED = "terminated", "Уволен"
    SUSPENDED = "suspended", "Приостановлен"
    PENDING = "pending", "На согласовании"
    REJECTED = "rejected", "Отклонён"


class Department(HrBase):
    name = models.CharField(max_length=255, unique=True)
    # D1: в исходнике это String(500) с обычным индексом, а НЕ PG-ltree
    # (комментарий «ltree stored as plain text» там вводит в заблуждение —
    # расширение не подключено). Иерархия — строковый путь вида "it.dev";
    # предки вычисляются как префиксы, см. interface.org_ancestors.
    path = models.CharField(max_length=500, unique=True)
    description = models.TextField(null=True, blank=True)
    # D3: циклический FK (в исходнике use_alter=True). Поле nullable, поэтому
    # Django-автодетектор сам разложит его на CreateModel + AddField.
    manager = models.ForeignKey(
        "hr.Employee",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="managed_department",
    )
    is_active = models.BooleanField(default=True, db_default=True)
    unit_type = models.CharField(
        max_length=20,
        choices=UnitType.choices,
        default=UnitType.DEPARTMENT,
        db_default=UnitType.DEPARTMENT.value,
    )

    class Meta:
        verbose_name = "Отдел"
        verbose_name_plural = "Отделы"

    def __str__(self) -> str:
        return self.name


class Position(HrBase):
    title = models.CharField(max_length=255, unique=True)
    department = models.ForeignKey(
        Department, on_delete=models.CASCADE, related_name="positions"
    )
    grade = models.IntegerField(default=1, db_default=1)  # 1–10
    description = models.TextField(null=True, blank=True)
    requirements = models.JSONField(null=True, blank=True)
    is_active = models.BooleanField(default=True, db_default=True)
    # Меньший вес = выше в иерархии (0 = верх). Глобально уникален.
    weight = models.IntegerField(unique=True, default=100, db_default=100)
    # Кэш из hr_levelthreshold; пересчитывается при смене weight.
    level = models.IntegerField(default=2, db_default=2, db_index=True)
    # Системные должности — базовые оргединицы (сидируются): их нельзя
    # переименовать/удалить через UI, но вес/отдел/права редактируемы.
    is_system = models.BooleanField(default=False, db_default=False, db_index=True)
    # Руководящая ли должность. Вместе с external_hierarchy включает внешнюю
    # иерархию (apps/access/services/hierarchy.py::_is_external_manager).
    # Умолчание False и НИКАКОГО бэкфилла: угадать руководителя по весу или
    # названию значило бы раздать видимость чужих компаний молча.
    is_manager = models.BooleanField(default=False, db_default=False, db_index=True)
    # Действует только у is_manager=True. Пара «не руководитель + inherit» —
    # законное состояние по умолчанию, поэтому ограничения в БД здесь нет:
    # оба условия проверяет разрешение прав, а не схема.
    external_hierarchy = models.CharField(
        max_length=16,
        choices=ExternalHierarchy.choices,
        default=ExternalHierarchy.INHERIT,
        db_default=ExternalHierarchy.INHERIT.value,
    )
    # Обслуживает ли должность дочерние компании: её роли действуют во всех
    # компаниях ниже по дереву владения (apps/access/services/inheritance.py).
    #
    # Отдельно от is_manager СОЗНАТЕЛЬНО, решением заказчика: «начальник людей»
    # и «работает на всю группу» — разные вещи. В холдинге обслуживают
    # дочерние компании 8 менеджеров из 12 человек, и ни один из них не
    # руководит сотрудниками ДО; переиспользовать is_manager значило бы либо
    # не дать прав бухгалтеру, либо соврать во внешней иерархии блока B.
    #
    # Умолчание False и никакого бэкфилла: догадка «кто обслуживает» раздала
    # бы права в чужих компаниях молча.
    serves_subsidiaries = models.BooleanField(
        default=False, db_default=False, db_index=True,
    )
    # Личное дело: категории, которые должность сама добавляет делу каждого, кто
    # на ней работает (МОЛ, коммерческая тайна, работа с детьми, медосмотр,
    # справки диспансеров) — коды из personnel_file.catalog.POSITION_CATEGORIES.
    # NULL и [] — одно и то же «ничего»: nullable, потому что expand-шаг
    # тенантной аппки (миграция 0041).
    personnel_file_categories = models.JSONField(null=True, blank=True)
    # Бывшая явная матрица прав (app/auth/hr_access.py в исходнике) — с
    # задачи 9 блока I «Единая модель прав» МЕРТВА для авторизации: права
    # кадрового домена считает apps.hr.rbac по узлам apps.access, эту
    # колонку не читая. Живых читателей ровно два: apps.hr.interface.
    # user_has_permission (контракт с apps.contracts до их перехода на узлы
    # access) и эвристика переноса apps.hr.access.classify_hr_level (только
    # ключ "hr_level", только для access_backfill_positions) — см. докстринг
    # apps/hr/tests/test_single_rbac_guards.py.
    #
    # Задача 10 блока I.2 закрыла запись hr_level: кадровый уровень доступа
    # живёт ТОЛЬКО в ролях apps.access (hr-junior…hr-lead), эта колонка ему
    # не второй источник истины. API должностей (apps/hr/schemas.py::
    # PositionPermissions, PositionCreate/PositionUpdate.permissions) с этой
    # задачи не объявляет поле hr_level вовсе — присланный ключ молча
    # отбрасывается (Pydantic v2 default extra="ignore"), пишется только
    # "permissions" (список ключей ради contracts.*). django-admin
    # (apps/hr/admin.py::PositionAdmin) тем же приёмом отбрасывает hr_level
    # при сохранении (фикс-раунд 1 той же задачи) — записать его через
    # платформу больше негде. hr_level в строках, заведённых ДО задачи 10
    # (или попавших в колонку напрямую через ORM/сид/ETL мимо обоих замков),
    # остаётся READ-ONLY: отдаётся ответом API
    # (position_service._serialize_permissions) и служит только эвристике
    # переноса; PATCH/PUT, тронувший ключ "permissions", перезаписывает
    # словарь ЦЕЛИКОМ и потому стирает унаследованный hr_level даже без
    # намерения — см. докстринг position_service.update_position.
    # Форма: {"hr_level": "junior|middle|senior|lead" | null, "permissions": [str, ...]}
    permissions = models.JSONField(null=True, blank=True)

    class Meta:
        verbose_name = "Должность"
        verbose_name_plural = "Должности"

    def __str__(self) -> str:
        return self.title


class Employee(HrBase):
    # D7: связь с apps.users — обычный int, а НЕ межаппный FK (межаппные FK
    # запрещены). Данные аккаунта берутся через apps.users.interface.
    user_id = models.IntegerField(null=True, blank=True, unique=True)
    first_name = models.CharField(max_length=100)
    last_name = models.CharField(max_length=100)
    middle_name = models.CharField(max_length=100, null=True, blank=True)
    email = models.CharField(max_length=255, unique=True)
    phone = models.CharField(max_length=20, null=True, blank=True)
    department = models.ForeignKey(
        Department, on_delete=models.PROTECT, related_name="employees"
    )
    position = models.ForeignKey(
        Position, on_delete=models.PROTECT, related_name="employees"
    )
    hire_date = models.DateField()
    termination_date = models.DateField(null=True, blank=True)
    status = models.CharField(
        max_length=20,
        choices=EmployeeStatus.choices,
        default=EmployeeStatus.ACTIVE,
        db_default=EmployeeStatus.ACTIVE.value,
    )
    avatar_url = models.CharField(max_length=500, null=True, blank=True)
    bio = models.TextField(null=True, blank=True)
    is_deleted = models.BooleanField(default=False, db_default=False)  # soft delete
    # Табельный номер (личное дело, этап 3; миграция 0042). Уникален среди
    # заданных: NULL у незаданного, пустую строку сервис в базу не пишет.
    personnel_number = models.CharField(max_length=32, null=True, blank=True, unique=True)

    class Meta:
        verbose_name = "Сотрудник"
        verbose_name_plural = "Сотрудники"

    def __str__(self) -> str:
        return f"{self.last_name} {self.first_name}"


class EmployeeDraft(HrBase):
    """Незаконченный ввод нового сотрудника (волна 3, п.16; миграция 0050).

    Живёт только на сервере: в нём ФИО, почта, оклад, ИИН и паспорт, и в
    браузерное хранилище они не попадают. Один черновик на автора в компании
    (таблица тенантная — компанию задаёт схема); автор — ``TokenPayload.user_id``
    голым числом, без межаппного FK. ``step`` — канонический номер шага
    мастера 1–7, не зависящий от того, какие шаги видны автору. ``data`` —
    ``{"form": {...}, "card_t2": {...}}`` по белому списку
    ``schemas.EmployeeDraftIn``; секции Т-2 — только при ``view`` и ``edit``
    их узла (``employee_draft_service``).
    """

    user_id = models.IntegerField(unique=True)
    step = models.PositiveSmallIntegerField(default=1)
    data = models.JSONField(default=dict)

    class Meta:
        verbose_name = "Черновик нового сотрудника"
        verbose_name_plural = "Черновики новых сотрудников"

    def __str__(self) -> str:
        return f"<EmployeeDraft(user_id={self.user_id}, step={self.step})>"


class LevelThreshold(HrBase):
    """Настраиваемое отображение диапазонов веса в уровни иерархии."""

    level_number = models.IntegerField(unique=True)
    weight_from = models.IntegerField()
    weight_to = models.IntegerField()
    label = models.CharField(max_length=100, null=True, blank=True)
    color = models.CharField(max_length=7, null=True, blank=True)

    class Meta:
        verbose_name = "Уровень должностей"
        verbose_name_plural = "Уровни должностей"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(weight_from__lte=models.F("weight_to")),
                name="ck_threshold_range",
            ),
            models.CheckConstraint(
                condition=models.Q(level_number__gte=1),
                name="ck_threshold_level_positive",
            ),
        ]

    def __str__(self) -> str:
        return f"L{self.level_number} ({self.weight_from}–{self.weight_to})"


class PositionWeightAudit(models.Model):
    """Append-only лог изменений веса/уровня должности.

    Порт services/hr/app/models/position_weight_audit.py. Не наследует
    HrBase — у исходника нет created_at/updated_at, только changed_at
    (server_default=func.now()). PK — BigInteger в исходнике (высокообъёмный
    аппенд-лог), поэтому BigAutoField, а не дефолтный AutoField аппки.
    Таблица — дефолтное имя Django: hr_positionweightaudit.
    """

    id = models.BigAutoField(primary_key=True)
    # db_index=False: FK по умолчанию создаёт отдельный индекс на position_id,
    # но составной indexes=[(position, changed_at)] ниже уже покрывает запросы
    # по одному position_id своим левым префиксом. Исходник имеет РОВНО один
    # (составной) индекс — не плодим лишний (ревью 100e2af, Minor #2).
    position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="weight_audits", db_index=False,
    )
    old_weight = models.IntegerField(null=True, blank=True)
    new_weight = models.IntegerField(null=True, blank=True)
    old_level = models.IntegerField(null=True, blank=True)
    new_level = models.IntegerField(null=True, blank=True)
    changed_by = models.IntegerField(null=True, blank=True)
    changed_at = models.DateTimeField(db_default=Now())
    reason = models.CharField(max_length=64, null=True, blank=True)

    class Meta:
        verbose_name = "Изменение веса должности"
        verbose_name_plural = "История весов должностей"
        # Составной индекс (position_id, changed_at) — порт
        # Index("ix_hr_position_weight_audit_position", "position_id", "changed_at").
        # Имя не задаём явно: Django сам генерирует детерминированное короткое
        # имя (см. max_name_length()) — не привязываемся к имени исходника,
        # у которого другое имя таблицы (hr_position_weight_audit vs
        # дефолтное hr_positionweightaudit здесь).
        indexes = [models.Index(fields=["position", "changed_at"])]

    def __str__(self) -> str:
        return f"Position #{self.position_id}: {self.old_weight}->{self.new_weight}"


class AuditLog(HrBase):
    """Аудит-лог HR-мутаций — порт services/hr/app/models/audit_log.py.

    Таблица — дефолтное имя Django: hr_auditlog (а не hr_audit_log исходника,
    решение D2, как и у остальных моделей домена).

    D10 — ``changed_by`` НЕ FK, хотя в исходнике объявлен как
    ``ForeignKey("hr_employees.id")``. Реальное значение, которое туда
    пишется — ``TokenPayload.user_id`` (id платформенного пользователя из
    JWT: ``employee_service.py`` везде передаёт ``changed_by_id=
    current_user.user_id``), а не PK строки ``Employee`` — то же
    ID-пространство, что и у ``Employee.user_id`` (решение D7), не
    пространство PK ``hr_employees``. FK на несовпадающее пространство ID
    означал бы, что Postgres откатывает КАЖДОЕ создание/изменение/удаление/
    перевод сотрудника всякий раз, когда действующий пользователь не
    оказался (случайно, по числовому совпадению) той же строкой в
    ``hr_employees`` — то есть почти всегда, а ``audit_service.log(...)`` в
    исходнике нигде не обёрнут в try/except (мутация обязана падать вместе
    с записью аудита). Этот путь не покрыт ни одним интеграционным тестом
    исходника (``test_permission_enforcement.py`` проверяет только матрицу
    прав), а аналогичное по смыслу поле ``PositionWeightAudit.changed_by``
    там же в исходнике уже сделано простым ``Integer`` без FK — тот же
    паттерн, применённый последовательно. Портируем как простой
    ``IntegerField`` (NOT NULL, как и в исходнике), без ``db_index``: ни
    сама колонка, ни исходник её отдельно не индексируют — только составной
    индекс ниже.
    """

    entity_type = models.CharField(max_length=50)  # employee | department | ...
    entity_id = models.IntegerField()
    action = models.CharField(max_length=20)  # create | update | delete
    old_values = models.JSONField(null=True, blank=True)
    new_values = models.JSONField(null=True, blank=True)
    changed_by = models.IntegerField()
    ip_address = models.CharField(max_length=45, null=True, blank=True)
    user_agent = models.CharField(max_length=500, null=True, blank=True)

    class Meta:
        verbose_name = "Запись аудита"
        verbose_name_plural = "Журнал аудита"
        # Порт Index("ix_audit_log_entity", "entity_type", "entity_id") —
        # единственный индекс исходника на этой таблице.
        indexes = [models.Index(fields=["entity_type", "entity_id"])]

    def __str__(self) -> str:
        return f"<AuditLog(id={self.id}, entity={self.entity_type}:{self.entity_id}, action='{self.action}')>"


class RelationType(models.TextChoices):
    DIRECT = "direct", "Прямое"
    FUNCTIONAL = "functional", "Функциональное"
    PROJECT = "project", "Проектное"


class ReportingRelation(HrBase):
    """Ячейка матрицы подчинения — порт services/hr/app/models/reporting_relation.py.

    Таблица — дефолтное имя Django: hr_reportingrelation (не hr_reporting_relations
    исходника, решение D2, как и у остальных моделей домена).

    Оба FK — ``on_delete=CASCADE`` и БЕЗ ``db_index=False``: в отличие от
    ``PositionWeightAudit.position`` (там лишний индекс убран, т.к. составной
    индекс уже покрывал запросы своим левым префиксом), у исходника здесь РОВНО
    два независимых индекса (``Index("ix_reporting_superior", ...)`` и
    ``Index("ix_reporting_subordinate", ...)`` — SQLAlchemy FK индекс не создаёт
    сам по себе). Django FK, наоборот, индексирует колонку по умолчанию — так
    дефолт Django воспроизводит оба индекса исходника без явного ``indexes=``.
    """

    superior_position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="subordinate_relations",
    )
    subordinate_position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="superior_relations",
    )
    relation_type = models.CharField(
        max_length=20,
        choices=RelationType.choices,
        default=RelationType.DIRECT,
        db_default=RelationType.DIRECT.value,
    )
    effective_from = models.DateField()
    effective_to = models.DateField(null=True, blank=True)

    class Meta:
        verbose_name = "Подчинение"
        verbose_name_plural = "Подчинения"
        constraints = [
            models.UniqueConstraint(
                fields=["superior_position", "subordinate_position", "relation_type"],
                name="uq_reporting_relation",
            ),
            models.CheckConstraint(
                condition=~models.Q(superior_position=models.F("subordinate_position")),
                name="ck_no_self_relation",
            ),
            models.CheckConstraint(
                condition=models.Q(relation_type__in=list(RelationType.values)),
                name="ck_relation_type",
            ),
        ]

    def __str__(self) -> str:
        return f"<ReportingRelation(sup={self.superior_position_id}, sub={self.subordinate_position_id}, type='{self.relation_type}')>"


class SubstitutionKind(models.TextChoices):
    PRIMARY = "primary", "Основной"
    RESERVE = "reserve", "Резервный"


class Substitution(HrBase):
    """Строка матрицы замещения ключевых должностей (HR-FRM-006).

    Замещающий — ДОЛЖНОСТЬ, а не сотрудник: документ руководства составлен
    по должностям, и только так правило переживает смену держателя —
    назначили нового главбуха, и матрица не устарела. Кто именно замещает
    сегодня, потребитель резолвит сам (``hr.interface.resolve_position_users``).

    Это ПРАВИЛО, а не событие отсутствия. ``valid_from``/``valid_to``
    описывают период действия самого правила (приказ подписан — приказ
    отменён), а не отпуск держателя: модели отсутствий в домене нет вовсе,
    и вопрос «болеет ли он сегодня» этой таблицей не решается.

    ``basis`` — колонка документа «Порядок оформления замещения» («Приказ
    ГД», «Приказ ГД; доверенность на банк»): в платформе замещение только
    отражается, юридическую силу ему даёт приказ, и ссылка на него обязана
    храниться рядом с правилом. ``note`` — колонка «Примечание» («Право
    первой подписи по доверенности»), она ограничивает то, что замещающий
    вправе делать, и теряться не должна.

    ``on_delete=CASCADE`` у обоих FK — как у ``ReportingRelation``: правило
    между двумя должностями не переживает ни одну из них. Практически
    удалить занятую должность и так нельзя (``Employee.position`` —
    ``PROTECT``).
    """

    position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="substitutions",
    )
    substitute_position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="substitutes_in",
    )
    kind = models.CharField(
        max_length=16,
        choices=SubstitutionKind.choices,
        default=SubstitutionKind.PRIMARY,
        db_default=SubstitutionKind.PRIMARY.value,
    )
    basis = models.CharField(max_length=255)
    note = models.CharField(max_length=255, null=True, blank=True)
    valid_from = models.DateField()
    valid_to = models.DateField(null=True, blank=True)

    class Meta:
        verbose_name = "Замещение"
        verbose_name_plural = "Матрица замещения"
        constraints = [
            models.CheckConstraint(
                condition=~models.Q(position=models.F("substitute_position")),
                name="ck_no_self_substitution",
            ),
            models.CheckConstraint(
                condition=models.Q(valid_to__isnull=True)
                | models.Q(valid_to__gte=models.F("valid_from")),
                # Суффикс "dates" — не "range": сторож
                # test_date_pairs_table_matches_the_database_constraints
                # (apps/core/tests/test_invariants.py) находит новые пары
                # дат ИМЕННО по ``ck_*dates``, иначе не заметит эту пару.
                name="ck_substitution_dates",
            ),
            models.CheckConstraint(
                condition=models.Q(kind__in=list(SubstitutionKind.values)),
                name="ck_substitution_kind",
            ),
            # Точное совпадение (должность, вид, дата начала) — ошибка ввода.
            # ПЕРЕСЕЧЕНИЯ периодов ловит substitution_service: выразить их
            # ограничением БД без EXCLUDE-констрейнта нельзя, а EXCLUDE
            # потребовал бы расширения btree_gist ради одной таблицы.
            models.UniqueConstraint(
                fields=["position", "kind", "valid_from"],
                name="uq_substitution_start",
            ),
        ]

    def __str__(self) -> str:
        return (f"<Substitution(pos={self.position_id}, "
                f"sub={self.substitute_position_id}, kind='{self.kind}')>")


class ActingAssignment(HrBase):
    """Временный исполнитель должности на период (мастер-план БЗО, D-22).

    Отличается от ``Substitution`` по сути: там ПРАВИЛО между должностями
    («главбуха замещает зам. главбуха» по приказу), здесь — СОБЫТИЕ: этот
    сотрудник исполняет эту должность с такого-то по такое-то число. Одна
    сущность закрывает оба случая ТЗ §16.1 п.6: должность пуста (новый
    держатель ещё не назначен) и держатель отсутствует (отпуск, болезнь —
    «заместитель пользователя на период» оформляется временным исполнителем
    его должности на те же даты). Назначают АДМ и HR вручную.

    На согласовании временный исполнитель попадает в разрешение должности
    (``hr.interface.resolve_position_users``) на дату, когда этап получает
    исполнителей; уже созданные задачи назначение не переписывает.

    Обе границы периода ВКЛЮЧИТЕЛЬНЫЕ и обязательны: бессрочный «временный»
    исполнитель — это новый держатель, и оформляется он назначением на
    должность, а не здесь. Пересечения периодов разрешены: двое исполнителей
    одной должности на одни даты получают этап оба.
    """

    position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="acting_assignments",
    )
    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="acting_assignments",
    )
    date_from = models.DateField()
    date_to = models.DateField()
    # Чем оформлено (приказ, распоряжение) — в платформе назначение только
    # отражается, юридическую силу ему даёт документ.
    basis = models.CharField(max_length=255)
    # Кто завёл запись (user_id из токена) — межаппный FK на users запрещён.
    assigned_by_id = models.IntegerField(null=True, blank=True)

    class Meta:
        verbose_name = "Временный исполнитель должности"
        verbose_name_plural = "Временные исполнители должностей"
        ordering = ["-date_from", "-id"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(date_to__gte=models.F("date_from")),
                name="ck_acting_assignment_dates",
            ),
        ]
        indexes = [
            models.Index(fields=["position", "date_from", "date_to"],
                         name="ix_acting_position_period"),
        ]

    def __str__(self) -> str:
        return (f"<ActingAssignment(pos={self.position_id}, emp={self.employee_id}, "
                f"{self.date_from}..{self.date_to})>")


class EmployeeReportingOverride(HrBase):
    """Персональное подчинение — сотрудник X подчиняется сотруднику Y
    НЕЗАВИСИМО от связей их должностей.

    Не порт: ``ReportingRelation`` работает с должностями и годами
    подчиняется должностной иерархии; здесь — точечное переопределение
    для конкретных людей (см. GET/POST/DELETE ``/org/employee-relations``).
    Приоритет разрешения руководителя в ``org_service.get_org_tree``:
    эта таблица -> ``ReportingRelation`` -> ``Department.manager`` ->
    эвристика по названию должности/пути отдела.

    ``effective_from``/``effective_to`` намеренно НЕ перенесены с
    ``ReportingRelation`` — там они пишутся, но ни один запрос по ним не
    фильтрует (см. докстринг ``org_service``); плодить те же мёртвые поля
    в новой модели незачем.

    ``created_by`` — id из JWT (``TokenPayload.user_id``, то же
    пространство, что ``Employee.user_id``), НЕ FK — как ``AuditLog.changed_by``.
    """

    superior = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="subordinate_overrides",
    )
    subordinate = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="superior_overrides",
    )
    relation_type = models.CharField(
        max_length=20,
        choices=RelationType.choices,
        default=RelationType.DIRECT,
        db_default=RelationType.DIRECT.value,
    )
    note = models.CharField(max_length=255, null=True, blank=True)
    created_by = models.IntegerField(null=True, blank=True)

    class Meta:
        verbose_name = "Подчинение сотрудника"
        verbose_name_plural = "Подчинения сотрудников"
        constraints = [
            models.UniqueConstraint(
                fields=["superior", "subordinate", "relation_type"],
                name="uq_employee_reporting_override",
            ),
            models.CheckConstraint(
                condition=~models.Q(superior=models.F("subordinate")),
                name="ck_no_self_employee_override",
            ),
            models.CheckConstraint(
                condition=models.Q(relation_type__in=list(RelationType.values)),
                name="ck_employee_override_relation_type",
            ),
            # Не более одного ПРЯМОГО руководителя на сотрудника —
            # functional/project не ограничены (матричная структура).
            models.UniqueConstraint(
                fields=["subordinate"],
                condition=models.Q(relation_type="direct"),
                name="ux_employee_override_one_direct_superior",
            ),
        ]

    def __str__(self) -> str:
        return f"<EmployeeReportingOverride(sup={self.superior_id}, sub={self.subordinate_id}, type='{self.relation_type}')>"


class OrgSettings(models.Model):
    """Key-value настройки поведения оргструктуры.

    D5: в исходнике наследует Base, а НЕ BaseModel — поэтому здесь
    models.Model и НЕТ created_at (есть только updated_at).
    """

    key = models.CharField(max_length=100, unique=True)
    value = models.CharField(max_length=500)
    description = models.TextField(null=True, blank=True)
    updated_at = models.DateTimeField(db_default=Now())

    class Meta:
        verbose_name = "Настройка оргструктуры"
        verbose_name_plural = "Настройки оргструктуры"

    def __str__(self) -> str:
        return f"{self.key}={self.value!r}"


class VacancyStatus(models.TextChoices):
    OPEN = "open", "Открыта"
    CLOSED = "closed", "Закрыта"
    ON_HOLD = "on_hold", "Приостановлена"


class ApplicationStatus(models.TextChoices):
    NEW = "new", "Новый"
    REVIEWED = "reviewed", "Рассмотрен"
    INTERVIEW = "interview", "Собеседование"
    OFFER = "offer", "Оффер"
    REJECTED = "rejected", "Отклонён"
    HIRED = "hired", "Принят"


class VacancyCloseReason(models.TextChoices):
    """Почему вакансия закрыта (рекрутинг от задачи, 22.11)."""

    FILLED = "filled", "Укомплектована"
    CANCELLED = "cancelled", "Отменена"
    MANUAL = "manual", "Закрыта"


class ApplicationSource(models.TextChoices):
    """Откуда пришёл кандидат — для отчёта рекрутера, не для логики."""

    HH = "hh", "hh.kz"
    REFERRAL = "referral", "Рекомендация"
    SITE = "site", "Сайт компании"
    SOCIAL = "social", "Соцсети"
    AGENCY = "agency", "Кадровое агентство"
    OTHER = "other", "Другое"


class ApplicationEventKind(models.TextChoices):
    CREATED = "created", "Кандидат добавлен"
    STAGE = "stage", "Смена этапа"
    INTERVIEW = "interview", "Собеседование назначено"
    EDITED = "edited", "Анкета изменена"
    EMPLOYEE = "employee", "Карточка сотрудника"


class _CurrentDate(models.Func):
    """``CURRENT_DATE`` без скобок — Postgres не принимает ``CURRENT_DATE()``.

    Порт ``server_default=func.current_date()`` (services/hr/app/models/vacancy.py
    ::Vacancy.opened_at) — тот же приём, что и ``Now()`` для created_at/updated_at,
    только для колонки типа DATE, для которой Django не даёт готового хелпера.
    """

    function = "CURRENT_DATE"
    template = "%(function)s"
    output_field = models.DateField()


class Vacancy(HrBase):
    """Порт services/hr/app/models/vacancy.py.

    Таблица — дефолтное имя Django: hr_vacancy (не hr_vacancies исходника,
    решение D2, как и у остальных моделей домена).
    """

    title = models.CharField(max_length=255)
    # FK NOT NULL без явного ondelete в исходнике -> PROTECT (тот же выбор,
    # что для Employee.department/position, см. docs/plans/2026-07-20-hr-domain.md
    # «Открытые вопросы» #2).
    department = models.ForeignKey(
        Department, on_delete=models.PROTECT, related_name="vacancies",
    )
    position = models.ForeignKey(
        Position, on_delete=models.PROTECT, related_name="vacancies",
    )
    # Text NOT NULL с клиентским default="" в исходнике (не server_default) —
    # db_default всё равно ставим (та же практика, что и у is_active/weight/…
    # в этом файле): защищает вставки мимо ORM от NOT NULL violation.
    description = models.TextField(default="", db_default="", blank=True)
    requirements = models.TextField(default="", db_default="", blank=True)
    status = models.CharField(
        max_length=20,
        choices=VacancyStatus.choices,
        default=VacancyStatus.OPEN,
        db_default=VacancyStatus.OPEN.value,
    )
    opened_at = models.DateField(db_default=_CurrentDate())
    closed_at = models.DateField(null=True, blank=True)
    # Nullable FK без явного ondelete в исходнике -> SET_NULL (тот же выбор,
    # что для Department.manager -> Employee).
    assigned_recruiter = models.ForeignKey(
        Employee, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="assigned_vacancies",
    )
    # ── Рекрутинг от задачи (22.11, apps/hr/recruitment) ─────────────────
    # Заявка — задача «Подбор сотрудника» в ``apps.tasks``, вакансия — её
    # предмет. Голый id задачи, без FK между аппками (тот же приём, что
    # ``Task.department_id``); рекрутер — исполнитель этой задачи, поэтому
    # ``assigned_recruiter`` новым кодом не пишется. У старых вакансий (ETL)
    # задачи нет.
    task_id = models.IntegerField(null=True, blank=True)
    headcount = models.PositiveSmallIntegerField(default=1, db_default=1)
    desired_start = models.DateField(null=True, blank=True)
    #: Автор заявки — id учётки (``TokenPayload.user_id``), как ``created_by``.
    requested_by = models.IntegerField(null=True, blank=True)
    close_reason = models.CharField(
        max_length=20, choices=VacancyCloseReason.choices, blank=True,
        default="", db_default="",
    )

    class Meta:
        verbose_name = "Вакансия"
        verbose_name_plural = "Вакансии"
        constraints = [
            models.UniqueConstraint(
                fields=["task_id"], condition=models.Q(task_id__isnull=False),
                name="uq_hr_vacancy_task",
            ),
            models.CheckConstraint(
                condition=models.Q(headcount__gte=1, headcount__lte=100),
                name="ck_hr_vacancy_headcount",
            ),
            models.CheckConstraint(
                condition=models.Q(close_reason__in=["", *VacancyCloseReason.values]),
                name="ck_hr_vacancy_close_reason",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.title} ({self.status})"


class Application(HrBase):
    """Отклик кандидата — порт services/hr/app/models/application.py.

    Таблица — дефолтное имя Django: hr_application (не hr_applications
    исходника, решение D2, как и у остальных моделей домена).
    """

    vacancy = models.ForeignKey(
        Vacancy, on_delete=models.PROTECT, related_name="applications",
    )
    #: Сборка ФИО из полей ниже — для архива, админки и старых строк ETL.
    candidate_name = models.CharField(max_length=255)
    # Почта необязательна с 22.11 (кандидаты в РК чаще оставляют телефон):
    # пустая строка, а не NULL — колонка была NOT NULL.
    candidate_email = models.CharField(max_length=255, blank=True, default="", db_default="")
    candidate_phone = models.CharField(max_length=20, null=True, blank=True)
    resume_url = models.CharField(max_length=500, null=True, blank=True)
    cover_letter = models.TextField(null=True, blank=True)
    status = models.CharField(
        max_length=30,
        choices=ApplicationStatus.choices,
        default=ApplicationStatus.NEW,
        db_default=ApplicationStatus.NEW.value,
    )
    applied_at = models.DateTimeField(db_default=Now())
    notes = models.TextField(null=True, blank=True)
    # ── Рекрутинг от задачи (22.11, apps/hr/recruitment) ─────────────────
    # ФИО раздельно — из них собирается карточка сотрудника принятого.
    last_name = models.CharField(max_length=100, blank=True, default="", db_default="")
    first_name = models.CharField(max_length=100, blank=True, default="", db_default="")
    middle_name = models.CharField(max_length=100, blank=True, default="", db_default="")
    source = models.CharField(
        max_length=20, choices=ApplicationSource.choices, blank=True,
        default="", db_default="",
    )
    #: Когда рекрутер отметил согласие кандидата на обработку ПДн.
    pd_consent_at = models.DateTimeField(null=True, blank=True)
    # Собеседование: кто проводит — учётка (``user_id``), его задача —
    # подзадача «Собеседование» заявки (голый id задачи).
    interview_at = models.DateTimeField(null=True, blank=True)
    interview_place = models.CharField(max_length=255, blank=True, default="", db_default="")
    interviewer_id = models.IntegerField(null=True, blank=True)
    interview_task_id = models.IntegerField(null=True, blank=True)
    # Выход: дата выхода и подзадача «Выход сотрудника».
    start_date = models.DateField(null=True, blank=True)
    onboarding_task_id = models.IntegerField(null=True, blank=True)
    #: Карточка сотрудника, заведённая по кандидату.
    employee = models.ForeignKey(
        Employee, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="from_applications",
    )
    rejection_reason = models.TextField(blank=True, default="", db_default="")
    status_changed_at = models.DateTimeField(null=True, blank=True)
    created_by = models.IntegerField(null=True, blank=True)

    class Meta:
        verbose_name = "Отклик на вакансию"
        verbose_name_plural = "Отклики на вакансии"

    def __str__(self) -> str:
        return f"{self.candidate_name} -> vacancy #{self.vacancy_id} ({self.status})"


class ApplicationEvent(models.Model):
    """Журнал кандидата: добавлен, этапы, собеседование, правка анкеты.

    Удаляется вместе с кандидатом (``CASCADE``): удаление анкеты — это
    удаление персональных данных, и история с ФИО в комментариях не должна
    их пережить."""

    application = models.ForeignKey(
        Application, on_delete=models.CASCADE, related_name="events",
    )
    kind = models.CharField(max_length=20, choices=ApplicationEventKind.choices)
    from_status = models.CharField(max_length=30, blank=True, default="", db_default="")
    to_status = models.CharField(max_length=30, blank=True, default="", db_default="")
    comment = models.TextField(blank=True, default="", db_default="")
    actor_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(db_default=Now())

    class Meta:
        verbose_name = "Событие кандидата"
        verbose_name_plural = "События кандидатов"
        ordering = ["created_at", "id"]

    def __str__(self) -> str:
        return f"<ApplicationEvent app={self.application_id} {self.kind}>"


# ═══════════════════════════════════════════════════════════════════════════
#  docs: Document (реляционная) + EmployeeDocumentBlob/EmployeeGroups
#  (ex-Mongo → JSONB, решение D6) — порт services/hr/app/models/document.py +
#  services/hr/app/mongo.py (коллекции hr_documents, hr_employee_groups).
# ═══════════════════════════════════════════════════════════════════════════

class Document(HrBase):
    """Порт services/hr/app/models/document.py::Document.

    Таблица — дефолтное имя Django: hr_document (не hr_documents исходника,
    решение D2, как и у остальных моделей домена).

    Оба FK (``employee``/``uploaded_by``) — без явного ondelete в исходнике
    -> PROTECT (тот же выбор, что для Vacancy.department/position,
    Application.vacancy). Без ``db_index=False`` — исходник не индексирует их
    явно, но конвенция порта (см. Vacancy.department/position) не убирает
    дефолтную индексацию Django FK без документированной причины (составной
    индекс, левый префикс и т.п.) — здесь такой причины нет.

    ``uploaded_by`` — единственное отступление от NOT NULL исходника
    (миграция ``0015_document_uploaded_by_nullable``): документы грузят и
    платформенные учётки без карточки сотрудника (admin, интеграции), а
    NOT NULL делал такую загрузку невозможной в принципе. Кто загрузил —
    не теряется: ``metadata["uploaded_by_user_id"]`` пишется всегда, в том
    числе когда карточка есть. ``on_delete`` оставлен PROTECT: он и дальше
    не даст удалить сотрудника, за которым числятся документы.

    ``metadata`` — исходник называет атрибут ``metadata_`` (маппится на
    колонку ``metadata``) ТОЛЬКО потому, что SQLAlchemy ``DeclarativeBase``
    резервирует имя ``metadata`` под свой ``MetaData``-реестр на уровне
    класса; Django такого ограничения не имеет, поэтому колонка и атрибут
    здесь называются одинаково — ``metadata``. Alias сохраняется на уровне
    wire-контракта в ``schemas.DocumentCreate`` (``metadata_``, alias
    ``"metadata"``), а не в модели.

    ``mime_type`` — клиентский SQLAlchemy ``default=...`` (не
    ``server_default``), но, как и у остальных подобных полей в этом файле
    (``Vacancy.description``, ``TimeEntry.break_minutes``, ...), порт всё
    равно ставит ``db_default``: вставка мимо ORM в NOT NULL-колонку иначе
    упадёт.
    """

    employee = models.ForeignKey(
        Employee, on_delete=models.PROTECT, related_name="documents",
    )
    title = models.CharField(max_length=255)
    doc_type = models.CharField(max_length=50)  # contract | order | certificate
    file_path = models.CharField(max_length=500)
    file_size = models.IntegerField()
    mime_type = models.CharField(
        max_length=100,
        default="application/octet-stream",
        db_default="application/octet-stream",
    )
    uploaded_by = models.ForeignKey(
        Employee, on_delete=models.PROTECT, related_name="uploaded_documents",
        null=True, blank=True,
    )
    metadata = models.JSONField(null=True, blank=True)

    class Meta:
        verbose_name = "Документ"
        verbose_name_plural = "Документы"

    def __str__(self) -> str:
        return f"<Document(id={self.id}, title='{self.title}', employee_id={self.employee_id})>"


class EmployeeDocumentBlob(models.Model):
    """Ex-Mongo коллекция ``hr_documents`` → JSONB (решение D6, PLAN.md §6.3).

    Таблица — дефолтное имя Django: hr_employeedocumentblob. ``employee_id``/
    ``doc_type``/``created_at`` — промотированы в реальные колонки (порт
    ``mongo.ensure_indexes``: ``create_index("sql_employee_id")``,
    ``create_index("doc_type")``, составной
    ``create_index([("sql_employee_id", 1), ("doc_type", 1)])``,
    ``create_index("created_at")`` — 4 индекса исходника, все воспроизведены
    ниже). ``data`` — ВСЁ остальное тело mongo-документа (``title``,
    ``content``, ``file_url``, ``file_size_bytes``, ``mime_type``, ``tags``,
    ``metadata``, ``updated_at`` как isoformat-строка, ``created_by_user_id``)
    — целиком, без выделения под-полей в отдельные колонки, буквально как
    просит бриф ("data (JSONField, всё тело)").

    ``employee_id`` НЕ ``ForeignKey`` — в исходнике это ``sql_employee_id``,
    "синтетический" внешний ключ, поддерживаемый по конвенции, а не FK-
    constraint'ом БД (докстринг ``app/mongo.py``/``app/schemas/mongo_document.py``
    прямо это оговаривает: "The link is maintained by convention, not by a
    database constraint"). Буквальный порт сохраняет это — обычный
    ``IntegerField``, не ``ForeignKey``.
    """

    employee_id = models.IntegerField(db_index=True)
    doc_type = models.CharField(max_length=50, db_index=True)
    data = models.JSONField(default=dict, db_default={})
    created_at = models.DateTimeField(db_default=Now(), db_index=True)

    class Meta:
        verbose_name = "Файл документа сотрудника"
        verbose_name_plural = "Файлы документов сотрудников"
        indexes = [models.Index(fields=["employee_id", "doc_type"])]

    def __str__(self) -> str:
        return f"<EmployeeDocumentBlob(id={self.id}, employee_id={self.employee_id}, doc_type='{self.doc_type}')>"


class EmployeeGroups(models.Model):
    """Ex-Mongo коллекция ``hr_employee_groups`` → JSONB (решение D6).

    Таблица — дефолтное имя Django: hr_employeegroups. Порт
    ``EmployeeGroupsService``/Т-2 repeating groups (``education``,
    ``experience``, ``relatives``) — под-модуль ``employee_card``, ещё НЕ
    перенесённый в apps.hr (см. ``services/hr/app/api/v1/employee_card.py``);
    здесь появляется только модель данных (бриф, решение D6, п.3) — CRUD и
    роутинг T-2 groups остаются задачей под-модуля employee_card.

    Ни ``created_at``, ни ``updated_at`` — в исходном mongo-документе их нет
    (``EmployeeGroupsService.read/replace`` не пишет никаких таймстампов),
    поэтому ``HrBase`` не наследуется буквально: только 2 поля, как в брифе.

    CRUD и роутинг Т-2 groups (``GET``/``PUT /employees/{id}/card/groups``) —
    под-модуль ``employee_card`` (см. секцию ниже) — перенесены.
    """

    employee_id = models.IntegerField(unique=True)
    data = models.JSONField(default=dict, db_default={})

    class Meta:
        verbose_name = "Группа сотрудников"
        verbose_name_plural = "Группы сотрудников"

    def __str__(self) -> str:
        return f"<EmployeeGroups(employee_id={self.employee_id})>"


# ═══════════════════════════════════════════════════════════════════════════
#  employee_card: EmployeeCard — Т-2 скалярные поля (финансы/личные данные/
#  сертификаты) — порт services/hr/app/models/employee_card.py.
# ═══════════════════════════════════════════════════════════════════════════

class Gender(models.TextChoices):
    MALE = "male", "Мужской"
    FEMALE = "female", "Женский"


class MaritalStatus(models.TextChoices):
    SINGLE = "single", "Не состоит в браке"
    MARRIED = "married", "Состоит в браке"
    DIVORCED = "divorced", "Разведён(а)"
    WIDOWED = "widowed", "Вдовец (вдова)"


class IdDocKind(models.TextChoices):
    """Документ, удостоверяющий личность, — РЕКВИЗИТЫ, а не копия.

    Бумажную копию удостоверения работодатель хранить не вправе (п. 10 ст. 7
    Закона РК «О персональных данных и их защите», с 11.02.2024): кадровик
    сверяет данные по оригиналу и переносит реквизиты в карточку Т-2 и
    трудовой договор. Виды — из ст. 32 ТК РК (иностранцы, ЛБГ, кандасы).
    """

    ID_CARD = "id_card", "Удостоверение личности РК"
    PASSPORT = "passport", "Паспорт РК"
    RESIDENCE_PERMIT = "residence_permit", "Вид на жительство"
    STATELESS = "stateless", "Удостоверение лица без гражданства"
    KANDAS = "kandas", "Удостоверение кандаса"
    FOREIGN_PASSPORT = "foreign_passport", "Паспорт иностранного гражданина"
    REFUGEE = "refugee", "Удостоверение беженца"


class CitizenshipKind(models.TextChoices):
    """Вид гражданства — для подбора документов личного дела: кроме граждан
    РК, всем нужны документы ст. 32 ТК РК (ВНЖ, удостоверение ЛБГ или
    кандаса). Страна — по-прежнему текстом в ``EmployeeCard.citizenship``."""

    KZ = "kz", "Гражданин РК"
    FOREIGN = "foreign", "Иностранный гражданин"
    STATELESS = "stateless", "Лицо без гражданства"
    KANDAS = "kandas", "Кандас"


class EmployeeCard(HrBase):
    """Порт services/hr/app/models/employee_card.py::EmployeeCard.

    Таблица — дефолтное имя Django: hr_employeecard (не hr_employee_card
    исходника, решение D2, как и у остальных моделей домена). Наследует
    ``HrBase`` — исходник наследует ``BaseModel`` (created_at/updated_at),
    как Employee/Department/Position, НЕ голый ``models.Model``, как
    EmployeeGroups/EmployeeDocumentBlob выше (у тех в исходном mongo-
    документе таймстампов нет вовсе — здесь же обычная SQL-таблица 1:1 с
    server_default на обеих колонках).

    ``employee_id`` — ``unique=True`` у исходника (``mapped_column(...,
    unique=True, index=True)`` — карточка ровно одна на сотрудника) ->
    ``OneToOneField`` (тот же приём, что EmployeeWeekTemplate/
    EmployeeShiftAssignment выше: Django W342 рекомендует OneToOneField
    вместо ``ForeignKey(unique=True)``). ``db_index=False``: unique уже даёт
    свой уникальный индекс — отдельный btree был бы чистым дублем (исходник
    тоже несёт ровно один индекс на этой колонке — комбинированный
    unique+index, не два отдельных).

    Остальные поля — скалярные Т-2 секции (без дефолтов в исходнике, все
    nullable): financial (salary/bonus/bank_account), personal
    (passport_data/inn/birth_date/birth_place/citizenship). Полевой
    RBAC-гейтинг этих секций живёт в
    ``services/employee_card_t2_service.py``, не в модели.

    Секции ``certs`` (СРО/охрана труда) здесь больше нет — она удалена
    вместе с колонками sro_permit_*/safety_cert_* миграцией 0016.
    """

    employee = models.OneToOneField(
        Employee, on_delete=models.CASCADE, related_name="card", db_index=False,
    )
    salary = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    bonus = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    bank_account = models.CharField(max_length=64, null=True, blank=True)
    passport_data = models.TextField(null=True, blank=True)
    inn = models.CharField(max_length=20, null=True, blank=True)
    birth_date = models.DateField(null=True, blank=True)
    birth_place = models.CharField(max_length=255, null=True, blank=True)
    citizenship = models.CharField(max_length=100, null=True, blank=True)

    # Анкета личной карточки Т-2 (личное дело, этап 2) — та же секция
    # ``personal`` и то же право (``hr.employees.passport``), что паспорт и ИИН.
    # Все поля nullable: expand-шаг тенантной аппки.
    gender = models.CharField(max_length=16, choices=Gender.choices, null=True, blank=True)
    marital_status = models.CharField(max_length=16, choices=MaritalStatus.choices,
                                      null=True, blank=True)
    registration_address = models.TextField(null=True, blank=True)
    residence_address = models.TextField(null=True, blank=True)
    id_doc_kind = models.CharField(max_length=32, choices=IdDocKind.choices,
                                   null=True, blank=True)
    id_doc_number = models.CharField(max_length=32, null=True, blank=True)
    id_doc_issued_by = models.CharField(max_length=255, null=True, blank=True)
    id_doc_issued_at = models.DateField(null=True, blank=True)
    id_doc_valid_to = models.DateField(null=True, blank=True)
    # Вид гражданства (миграция 0041) — для подбора документов личного дела.
    # Пусто — подбор пробует распознать «РК» в тексте ``citizenship``.
    citizenship_kind = models.CharField(max_length=16, choices=CitizenshipKind.choices,
                                        null=True, blank=True)

    class Meta:
        verbose_name = "Карточка сотрудника"
        verbose_name_plural = "Карточки сотрудников"

    def __str__(self) -> str:
        return f"<EmployeeCard(employee_id={self.employee_id})>"


# ═══════════════════════════════════════════════════════════════════════════
#  time-core: TimeEntry + StaffingPosition + PersonnelHistory — порт
#  services/hr/app/models/{time_tracking,staffing,personnel_history}.py
# ═══════════════════════════════════════════════════════════════════════════

class TimeEntry(HrBase):
    """Запись учёта рабочего времени — порт models/time_tracking.py.

    Таблица — дефолтное имя Django: hr_timeentry (не hr_time_entries
    исходника, решение D2, как и у остальных моделей домена).
    """

    # FK NOT NULL без явного ondelete в исходнике -> PROTECT (та же практика,
    # что для Employee.department/position, Vacancy.department/position).
    # db_index=False: составной UniqueConstraint (employee, date, start_time)
    # ниже уже покрывает employee_id своим левым префиксом — исходник тоже не
    # индексирует employee_id отдельно (нет отдельного index=True на колонке,
    # только UniqueConstraint) — тот же приём, что и у
    # PositionWeightAudit.position (левый префикс составного индекса).
    employee = models.ForeignKey(
        Employee, on_delete=models.PROTECT, related_name="time_entries", db_index=False,
    )
    date = models.DateField()
    start_time = models.TimeField()
    end_time = models.TimeField()
    break_minutes = models.IntegerField(default=0, db_default=0)
    description = models.TextField(null=True, blank=True)
    project = models.CharField(max_length=255, null=True, blank=True)
    task = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        verbose_name = "Отметка времени"
        verbose_name_plural = "Учёт времени"
        constraints = [
            models.UniqueConstraint(
                fields=["employee", "date", "start_time"], name="uq_employee_time_entry",
            ),
        ]

    def __str__(self) -> str:
        return f"<TimeEntry(id={self.id}, employee_id={self.employee_id}, date={self.date})>"


# Сосед — только через interface (apps/core/tests/test_app_isolation.py).
# Из signoff здесь берётся ровно один класс — абстрактная примесь.
#
# Импорт НЕ в шапке файла (как у apps.contracts.models — там цикла нет),
# а здесь, НИЖЕ Department/Position/Employee/EmployeeStatus: у ``signoff``
# ЭТИ ЖЕ классы — рантайм-зависимость (``services/engine.py`` резолвит
# согласующих по HR-должности через ``apps.hr.interface``), поэтому импорт
# в шапку замкнул бы цикл apps.hr.models → apps.signoff.interface →
# apps.signoff.services.engine → apps.hr.interface → apps.hr.models (ещё не
# доисполненный) и падал бы ImportError на самом импорте Department. К
# моменту этой строки нужные классы уже определены в модуле, и
# apps.hr.interface получает их без проблем.
from apps.signoff import interface as signoff


class StaffingPosition(signoff.Approvable, HrBase):
    """Строка штатного расписания — порт models/staffing.py.

    Таблица — дефолтное имя Django: hr_staffingposition (не
    hr_staffing_positions исходника, решение D2). Оба FK исходник объявляет
    с явным ``index=True`` — дефолтное индексирование Django FK уже
    воспроизводит это без дополнительных пометок.

    Блок G: строка 2 матрицы полномочий HR-FRM-004 («Утверждение и
    изменение штатного расписания УК»). Согласуется СТРОКА, а не расписание
    целиком: контейнера «штатное расписание» в домене нет, а приказ на
    практике меняет конкретную позицию — добавить единицу, изменить оклад.
    Примесь добавляет колонку ``approval_state`` в ЭТУ таблицу; межаппного
    FK при этом не возникает.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.staffing_position"

    position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="staffing_lines",
    )
    department = models.ForeignKey(
        Department, on_delete=models.CASCADE, related_name="staffing_lines",
    )
    grade = models.IntegerField(null=True, blank=True)
    headcount = models.DecimalField(max_digits=5, decimal_places=2, default=1, db_default=1)
    salary = models.DecimalField(max_digits=12, decimal_places=2, default=0, db_default=0)
    note = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        verbose_name = "Штатная единица"
        verbose_name_plural = "Штатное расписание"

    def __str__(self) -> str:
        return (f"<StaffingPosition(id={self.id}, position_id={self.position_id}, "
                f"department_id={self.department_id})>")


class PersonnelHistoryEventType(models.TextChoices):
    """Порт ``EVENT_TYPES`` (простой tuple в исходнике, models/personnel_history.py)."""

    HIRED = "hired", "Принят"
    DISMISSED = "dismissed", "Уволен"
    TRANSFER = "transfer", "Перевод"
    PROMOTION = "promotion", "Повышение"
    DEMOTION = "demotion", "Понижение"
    OTHER = "other", "Другое"


class PersonnelHistory(HrBase):
    """Кадровая история (HR-событие) — порт models/personnel_history.py.

    Таблица — дефолтное имя Django: hr_personnelhistory (не
    hr_personnel_history исходника, решение D2).
    """

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="personnel_history",
    )
    event_type = models.CharField(
        max_length=20,
        choices=PersonnelHistoryEventType.choices,
        default=PersonnelHistoryEventType.OTHER,
        db_default=PersonnelHistoryEventType.OTHER.value,
        db_index=True,
    )
    event_date = models.DateField(db_index=True)

    from_department = models.ForeignKey(
        Department, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="personnel_history_from",
    )
    to_department = models.ForeignKey(
        Department, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="personnel_history_to",
    )
    from_position = models.ForeignKey(
        Position, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="personnel_history_from_position",
    )
    to_position = models.ForeignKey(
        Position, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="personnel_history_to_position",
    )

    # 255, а не 64 исходника: утверждённый кадровый приказ пишет сюда своё
    # основание (``PersonnelOrder.basis``, тоже 255), и на обычном тексте
    # «Приказ ГД № 123-К от 01.10.2026 «О приёме…»» короткая колонка роняла
    # решение согласующего целиком — колбэк идёт внутри транзакции движка
    # (миграция 0034).
    order_number = models.CharField(max_length=255, default="", db_default="")
    comment = models.TextField(default="", db_default="")

    # Приказ, из которого запись родилась. Заполнен только у записей,
    # созданных АВТОМАТИЧЕСКИ при утверждении приказа (блок G); всё, что
    # кадровик завёл руками через ``personnel_history_service``, остаётся с
    # NULL, и старые строки миграция не трогает.
    #
    # Связь нужна не ради навигации, а ради ЕДИНСТВЕННОСТИ. Утвердить один и
    # тот же приказ можно дважды штатным путём: согласующий возвращает
    # завершённый процесс на доработку (``engine.reopen``), приказ правят и
    # отправляют ЗАНОВО, новым процессом. Без этой связи колбэк искал бы
    # прежнюю запись по самим данным события — и после правки даты или
    # должности не нашёл бы её, оставив УСТАРЕВШУЮ запись рядом с новой.
    # ``OneToOne`` ставит единственность на уровне БД, а не договорённости:
    # одна запись истории на приказ, что бы в нём ни поправили.
    #
    # ``SET_NULL``, а не ``CASCADE``: удалённый документ не должен стирать
    # кадровую историю человека — она переживает приказ.
    source_order = models.OneToOneField(
        "PersonnelOrder", null=True, blank=True, on_delete=models.SET_NULL,
        related_name="history_entry",
    )

    # D10-подобное решение (см. AuditLog.changed_by выше): TokenPayload.user_id
    # платформенного пользователя (то же ID-пространство, что Employee.user_id,
    # решение D7) — НЕ PK hr_employees, поэтому простой IntegerField без FK,
    # ровно как и в исходнике (комментарий там: "no FK — user lives in
    # user-service").
    created_by = models.IntegerField(null=True, blank=True, db_index=True)

    class Meta:
        verbose_name = "Кадровое событие"
        verbose_name_plural = "Кадровая история"

    def __str__(self) -> str:
        return f"<PersonnelHistory(id={self.id}, employee_id={self.employee_id}, event={self.event_type})>"


class PersonnelOrderKind(models.TextChoices):
    HIRE = "hire", "Приём"
    DISMISS = "dismiss", "Увольнение"
    TRANSFER = "transfer", "Перевод"


class PersonnelOrder(signoff.Approvable, HrBase):
    """Кадровый приказ — строки 5, 6, 7 матрицы HR-FRM-004.

    Согласуется ПРИКАЗ, а не запись кадровой истории (решение заказчика
    16.09.2026): ``PersonnelHistory`` остаётся журналом состоявшегося, и её
    читателям — карточке сотрудника, стажу, отчётам — не нужно знать про
    состояние согласования. Запись в журнал появляется в момент утверждения
    (``approval_hooks._personnel_order_on_approved``).

    Три строки матрицы — один тип предмета. Приём специалиста (5), приём
    руководителя блока (6) и назначение директора дочернего общества (7)
    различаются не действием, а КАТЕГОРИЕЙ должности и компанией, и маршрут
    ветвится по фактам ``is_manager``/``position_level``/
    ``target_company_slug``. Три модели с одинаковыми полями лишили бы
    маршрут возможности сказать «для руководителей блоков — такой-то этап».

    ``employee`` и ``candidate_name`` — «или/или»: увольнение и перевод про
    существующего человека, приём — про того, чьей карточки ещё нет.
    Заводить карточку по приказу автоматически нельзя: имя строкой не
    содержит ни почты, ни даты рождения, ни документов, и «сотрудник,
    созданный из приказа» оказался бы наполовину пустым.

    ``target_company_slug`` пуст для приказов своей компании. Он не FK и не
    проверяется на существование: компании живут в ``public``, кадры — в
    схеме компании, и межаппных FK в платформе нет; резолвит его маршрут
    через ``companies.interface`` уже на своей стороне.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.personnel_order"

    kind = models.CharField(
        max_length=16, choices=PersonnelOrderKind.choices,
        default=PersonnelOrderKind.HIRE, db_default=PersonnelOrderKind.HIRE.value,
        db_index=True,
    )
    employee = models.ForeignKey(
        Employee, null=True, blank=True, on_delete=models.CASCADE,
        related_name="personnel_orders",
    )
    candidate_name = models.CharField(max_length=255, default="", db_default="")
    position = models.ForeignKey(
        Position, on_delete=models.PROTECT, related_name="personnel_orders",
    )
    department = models.ForeignKey(
        Department, on_delete=models.PROTECT, related_name="personnel_orders",
    )
    target_company_slug = models.CharField(
        max_length=63, null=True, blank=True, db_index=True,
    )
    effective_date = models.DateField()
    salary = models.DecimalField(max_digits=12, decimal_places=2, default=0, db_default=0)
    basis = models.CharField(max_length=255, default="", db_default="")
    comment = models.TextField(default="", db_default="")

    class Meta:
        verbose_name = "Кадровый приказ"
        verbose_name_plural = "Кадровые приказы"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(employee__isnull=False) | ~models.Q(candidate_name=""),
                name="ck_personnel_order_subject",
            ),
        ]

    def __str__(self) -> str:
        return f"<PersonnelOrder(id={self.id}, kind='{self.kind}', pos={self.position_id})>"


class BonusKind(models.TextChoices):
    KPI = "kpi", "По KPI"
    ONE_TIME = "one_time", "Разовая"
    ANNUAL = "annual", "Годовая"


class Bonus(signoff.Approvable, HrBase):
    """Премирование работника — строка 8 матрицы HR-FRM-004.

    Примечание документа: «По KPI и Положению о премировании» — отсюда
    ``kind`` и ``basis``: маршрут отличает премию по KPI от разовой, а
    ссылка на положение хранится рядом с суммой.

    Сумма — главный факт этого предмета (roadmap §6.2 называет её первой из
    трёх), поэтому она обязательна и строго положительна: «премия на 0 ₸» —
    ошибка ввода, а не решение, и согласовывать её нечего.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.bonus"

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="bonuses")
    kind = models.CharField(
        max_length=16, choices=BonusKind.choices,
        default=BonusKind.ONE_TIME, db_default=BonusKind.ONE_TIME.value)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    period = models.CharField(max_length=32, default="", db_default="")
    basis = models.CharField(max_length=255, default="", db_default="")
    comment = models.TextField(default="", db_default="")

    class Meta:
        verbose_name = "Премия"
        verbose_name_plural = "Премии"
        constraints = [
            models.CheckConstraint(condition=models.Q(amount__gt=0),
                                   name="ck_bonus_amount_positive"),
        ]

    def __str__(self) -> str:
        return f"<Bonus(id={self.id}, employee_id={self.employee_id}, amount={self.amount})>"


class ReprimandSeverity(models.TextChoices):
    REMARK = "remark", "Замечание"
    REPRIMAND = "reprimand", "Выговор"
    SEVERE = "severe", "Строгий выговор"


class Reprimand(signoff.Approvable, HrBase):
    """Дисциплинарное взыскание — строка 9 матрицы HR-FRM-004.

    ``severity`` — не украшение: маршрут по нему ветвится (замечание и
    строгий выговор проходят разный круг согласования), и это тот самый
    случай, ради которого у предмета вообще есть факты.

    Автоматических последствий у утверждения нет (решение 11 плана блока G):
    взыскание объявляет приказ, а не платформа.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.reprimand"

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="reprimands")
    severity = models.CharField(
        max_length=16, choices=ReprimandSeverity.choices,
        default=ReprimandSeverity.REMARK, db_default=ReprimandSeverity.REMARK.value,
        db_index=True)
    event_date = models.DateField()
    reason = models.TextField()
    basis = models.CharField(max_length=255, default="", db_default="")

    class Meta:
        verbose_name = "Дисциплинарное взыскание"
        verbose_name_plural = "Дисциплинарные взыскания"

    def __str__(self) -> str:
        return f"<Reprimand(id={self.id}, employee_id={self.employee_id}, severity='{self.severity}')>"


class LeaveKind(models.TextChoices):
    ANNUAL = "annual", "Ежегодный оплачиваемый"
    UNPAID = "unpaid", "Без содержания"
    SICK = "sick", "По болезни"
    STUDY = "study", "Учебный"
    PARENTAL = "parental", "По уходу за ребёнком"


class LeaveRequest(signoff.Approvable, HrBase):
    """Заявление на отпуск — строка 10б матрицы HR-FRM-004.

    Заказчик развёл строку 10 на три предмета (решение 16.09.2026): график,
    отпуск и командировка ведут себя слишком по-разному, чтобы быть одной
    моделью с необязательными полями. Эта модель — только отпуск.

    Срок отпуска (roadmap §6.2 называет его вторым из трёх поимённых
    фактов) считается ``(date_to - date_from).days + 1`` — границы
    включительные, отпуск с 1-го по 1-е число это ОДИН день, а не ноль.
    Считается в ``approval_hooks._leave_request_facts``, а не хранится
    полем: хранимое разъехалось бы с датами при первой же правке.

    Утверждение не имеет автоматических последствий (решение 11 плана
    блока G — единственный такой эффект во всём блоке принадлежит
    кадровому приказу): отпуск не проставляет отсутствие в календаре и не
    трогает табель, это отдельное действие кадровика.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.leave_request"

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="leave_requests")
    kind = models.CharField(
        max_length=16, choices=LeaveKind.choices,
        default=LeaveKind.ANNUAL, db_default=LeaveKind.ANNUAL.value,
        db_index=True)
    date_from = models.DateField()
    date_to = models.DateField()
    basis = models.CharField(max_length=255, default="", db_default="")
    comment = models.TextField(default="", db_default="")

    class Meta:
        verbose_name = "Заявление на отпуск"
        verbose_name_plural = "Заявления на отпуск"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(date_to__gte=models.F("date_from")),
                name="ck_leaverequest_dates",
            ),
        ]

    def __str__(self) -> str:
        return f"<LeaveRequest(id={self.id}, employee_id={self.employee_id}, kind='{self.kind}')>"


class BusinessTrip(signoff.Approvable, HrBase):
    """Командировка — строка 10в матрицы HR-FRM-004.

    ``country`` — двухбуквенный код; пусто значит «своя страна» (внутренняя
    командировка). Сумма командировки (``estimated_cost``) — тоже факт
    маршрута: согласование ветвится по ней так же, как по сумме премии у
    строки 8.

    Срок командировки считается в фактах тем же способом и по той же
    причине, что и срок отпуска у ``LeaveRequest`` — см. её докстринг.

    Утверждение не имеет автоматических последствий (решение 11 плана
    блока G): проездные документы и приказ на командировку оформляет
    кадровик, платформа их не порождает.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.business_trip"

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="business_trips")
    destination = models.CharField(max_length=255)
    country = models.CharField(max_length=2, default="", db_default="")
    purpose = models.CharField(max_length=255, default="", db_default="")
    date_from = models.DateField()
    date_to = models.DateField()
    estimated_cost = models.DecimalField(max_digits=12, decimal_places=2,
                                         default=0, db_default=0)
    basis = models.CharField(max_length=255, default="", db_default="")

    class Meta:
        verbose_name = "Командировка"
        verbose_name_plural = "Командировки"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(date_to__gte=models.F("date_from")),
                name="ck_businesstrip_dates",
            ),
        ]

    def __str__(self) -> str:
        return f"<BusinessTrip(id={self.id}, employee_id={self.employee_id}, destination='{self.destination}')>"


# ═══════════════════════════════════════════════════════════════════════════
#  calendar: WeekTemplate + CalendarDay + EmployeeWeekTemplate + ShiftPattern +
#  EmployeeShiftAssignment + EmployeeDayOverride — порт services/hr/app/models/
#  calendar.py (6 таблиц).
# ═══════════════════════════════════════════════════════════════════════════
#
# day_type у исходника — ПРОСТАЯ String(16)/String(20), без SQLAlchemy Enum на
# уровне колонки (валидация набора {"working","weekend","holiday","short"}
# живёт только в pydantic-схемах роутера — app/schemas/calendar.py). Порт
# сохраняет это буквально: CharField БЕЗ choices= (никакой TextChoices здесь
# не было бы у самого исходника — choices были бы ложной строгостью на уровне
# БД, которой контракт не несёт).
#
# default=... у исходника (WeekTemplate.days/is_default, ShiftPattern.slots/
# holidays_off, CalendarDay/EmployeeDayOverride.norm_hours) — КЛИЕНТСКИЙ
# SQLAlchemy default (не server_default), но, как и у TimeEntry.break_minutes
# выше, порт всё равно ставит db_default: тот же принцип HrBase — без него
# вставка мимо ORM в NOT NULL колонку падает.

class WeekTemplate(HrBase):
    """Недельный шаблон (5/2, 6/1, ...) — порт models/calendar.py::WeekTemplate.

    Таблица — дефолтное имя Django: hr_weektemplate (не hr_week_templates
    исходника, решение D2).
    """

    name = models.CharField(max_length=100)
    is_default = models.BooleanField(default=False, db_default=False)
    # {"0": {"type": "working"|"weekend", "hours": <number>}, ..., "6": {...}}
    # — ключи "0".."6" (понедельник..воскресенье), валидируется в schemas.py.
    days = models.JSONField(default=dict, db_default={})

    class Meta:
        verbose_name = "Шаблон недели"
        verbose_name_plural = "Шаблоны недели"

    def __str__(self) -> str:
        return self.name


class CalendarDay(HrBase):
    """Национальный оверрайд дня (праздник/перенос) — порт
    models/calendar.py::CalendarDay.

    Таблица — дефолтное имя Django: hr_calendarday (не hr_calendar_days
    исходника, решение D2). ``day`` — ``unique=True`` у исходника даёт И
    ``unique``, И ``index`` НА ОДНОЙ колонке (SQLAlchemy
    ``unique=True, index=True`` на одной колонке сливаются в один уникальный
    индекс, не два) — Django ``unique=True`` уже создаёт ровно такой же
    единственный уникальный индекс сам по себе, доп. ``db_index`` не нужен.
    """

    day = models.DateField(unique=True)
    day_type = models.CharField(max_length=16)
    norm_hours = models.DecimalField(max_digits=4, decimal_places=2, default=0, db_default=0)
    note = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        verbose_name = "День календаря"
        verbose_name_plural = "Производственный календарь"

    def __str__(self) -> str:
        return f"{self.day} ({self.day_type})"


class EmployeeWeekTemplate(HrBase):
    """Назначение недельного шаблона сотруднику (не более одного) — порт
    models/calendar.py::EmployeeWeekTemplate.

    Таблица — дефолтное имя Django: hr_employeeweektemplate (не
    hr_employee_week_template исходника, решение D2). ``employee_id`` —
    ``unique=True`` у исходника (максимум одна строка на сотрудника) ->
    ``OneToOneField`` (Django-предупреждение W342 явно рекомендует его вместо
    ``ForeignKey(unique=True)``). ``db_index=False``: unique-ограничение уже
    даёт свой уникальный индекс — отдельный btree-индекс поверх него был бы
    чистым дублем (исходник тоже несёт РОВНО один индекс на этой колонке —
    комбинированный unique+index).
    """

    employee = models.OneToOneField(
        Employee, on_delete=models.CASCADE, related_name="week_template_assignment", db_index=False,
    )
    week_template = models.ForeignKey(
        WeekTemplate, on_delete=models.CASCADE, related_name="employee_assignments",
    )

    class Meta:
        verbose_name = "Шаблон недели сотрудника"
        verbose_name_plural = "Шаблоны недели сотрудников"

    def __str__(self) -> str:
        return f"<EmployeeWeekTemplate(employee_id={self.employee_id}, week_template_id={self.week_template_id})>"


class ShiftPattern(HrBase):
    """Циклический график смен — порт models/calendar.py::ShiftPattern.

    Таблица — дефолтное имя Django: hr_shiftpattern (не hr_shift_patterns
    исходника, решение D2).
    """

    name = models.CharField(max_length=100)
    # [{"type": "work"|"off", "hours": <number>}, ...]; len(slots) = длина цикла.
    slots = models.JSONField(default=list, db_default=[])
    holidays_off = models.BooleanField(default=False, db_default=False)

    class Meta:
        verbose_name = "Шаблон смены"
        verbose_name_plural = "Шаблоны смен"

    def __str__(self) -> str:
        return self.name


class EmployeeShiftAssignment(HrBase):
    """Назначение сменного графика сотруднику (не более одного;
    взаимоисключающе с EmployeeWeekTemplate на уровне сервиса) — порт
    models/calendar.py::EmployeeShiftAssignment.

    Таблица — дефолтное имя Django: hr_employeeshiftassignment (не
    hr_employee_shift_assignment исходника, решение D2). Тот же приём, что и
    EmployeeWeekTemplate.employee выше: OneToOneField + db_index=False (unique
    уже покрывает индекс, исходник несёт ровно один индекс на колонке).
    """

    employee = models.OneToOneField(
        Employee, on_delete=models.CASCADE, related_name="shift_assignment", db_index=False,
    )
    shift_pattern = models.ForeignKey(
        ShiftPattern, on_delete=models.CASCADE, related_name="employee_assignments",
    )
    anchor_date = models.DateField()

    class Meta:
        verbose_name = "Назначение смены"
        verbose_name_plural = "Назначения смен"

    def __str__(self) -> str:
        return f"<EmployeeShiftAssignment(employee_id={self.employee_id}, shift_pattern_id={self.shift_pattern_id})>"


class EmployeeDayOverride(HrBase):
    """Персональный оверрайд дня сотрудника — порт
    models/calendar.py::EmployeeDayOverride.

    Таблица — дефолтное имя Django: hr_employeedayoverride (не
    hr_employee_day_override исходника, решение D2). В ОТЛИЧИЕ от
    EmployeeWeekTemplate/EmployeeShiftAssignment выше: здесь исходник несёт
    ДВА независимых индекса на ``employee_id`` — явный ``index=True`` НА
    КОЛОНКЕ (одиночный) ПЛЮС составной ``UniqueConstraint(employee_id, day)``
    (у которого employee_id — только левый префикс). Это не совпадает со
    случаем PositionWeightAudit.position (там был ровно один составной индекс
    без отдельного одиночного) — тут db_index НЕ убираем: FK
    ``employee`` оставлен с дефолтным Django db_index=True, что и
    воспроизводит оба индекса исходника (одиночный от FK + составной от
    UniqueConstraint ниже).
    """

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="day_overrides",
    )
    day = models.DateField()
    day_type = models.CharField(max_length=16)
    norm_hours = models.DecimalField(max_digits=4, decimal_places=2, default=0, db_default=0)
    note = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        verbose_name = "Исключение по дню"
        verbose_name_plural = "Исключения по дням"
        constraints = [
            models.UniqueConstraint(fields=["employee", "day"], name="uq_hr_emp_day_override"),
        ]

    def __str__(self) -> str:
        return f"<EmployeeDayOverride(employee_id={self.employee_id}, day={self.day})>"


# ═══════════════════════════════════════════════════════════════════════════
#  pmo: PMO + PMODepartment + PMOPosition + PMOMember — порт
#  services/hr/app/models/pmo.py (4 таблицы).
# ═══════════════════════════════════════════════════════════════════════════
#
# Таблицы — дефолтные имена Django (решение D2, как и весь остальной файл):
# hr_pmo (не hr_pmos исходника), hr_pmodepartment (не hr_pmo_departments),
# hr_pmoposition (не hr_pmo_positions), hr_pmomember (не hr_pmo_members).
#
# PMODepartment/PMOPosition — составной PK (``pmo_id``, ``department_id``/
# ``position_id``) в исходнике (оба поля ``primary_key=True`` у SQLAlchemy,
# без отдельного суррогатного id) -> Django 5.2 ``models.CompositePrimaryKey``
# (поле обязано называться ``pk``). PMOMember, в отличие от них, наследует
# ``BaseModel``... нет — НЕ наследует: исходник объявляет её как ``Base``
# (не ``BaseModel``) с собственным явным ``id: Mapped[int] = mapped_column(
# Integer, primary_key=True, autoincrement=True)`` — обычный суррогатный PK,
# как у остальных моделей порта без HrBase (см. OrgSettings). Ни у неё, ни у
# PMODepartment/PMOPosition НЕТ created_at/updated_at (только PMO наследует
# BaseModel в исходнике -> здесь HrBase).


class PMOStatus(models.TextChoices):
    ACTIVE = "active", "Активен"
    SUSPENDED = "suspended", "Приостановлен"
    CLOSED = "closed", "Закрыт"


class PMO(HrBase):
    """Проектный офис — порт models/pmo.py::PMO."""

    name = models.CharField(max_length=200)
    code = models.CharField(max_length=50, unique=True)
    description = models.TextField(null=True, blank=True)
    # Nullable FK без явного ondelete в исходнике -> SET_NULL (тот же выбор,
    # что для Department.manager/Vacancy.assigned_recruiter выше в этом файле).
    head_employee = models.ForeignKey(
        Employee, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="headed_pmos",
    )
    status = models.CharField(
        max_length=20,
        choices=PMOStatus.choices,
        default=PMOStatus.ACTIVE,
        db_default=PMOStatus.ACTIVE.value,
    )

    class Meta:
        verbose_name = "Проектный офис"
        verbose_name_plural = "Проектные офисы"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(status__in=list(PMOStatus.values)),
                name="ck_pmo_status",
            ),
        ]
        # СТРАННОСТЬ исходника, НЕ воспроизводим байт-в-байт: колонка ``code``
        # несёт И column-level ``unique=True`` (mapped_column), И ОТДЕЛЬНЫЙ
        # именованный ``Index("ix_hr_pmos_code", "code", unique=True)`` в
        # __table_args__ — это два независимых SQLAlchemy-конструкта на
        # одной колонке (в отличие от CalendarDay.day выше, где unique=True
        # И index=True стоят на ОДНОМ вызове mapped_column и сливаются в один
        # индекс сами), то есть реально ДВА идентичных уникальных индекса на
        # ``code`` в БД исходника. Как и в остальных задокументированных
        # местах этого файла (PositionWeightAudit.position,
        # EmployeeWeekTemplate/EmployeeShiftAssignment.employee) — не плодим
        # дубль, оставляем один уникальный индекс (field-level unique=True
        # выше). ``status`` — обычный некомпозитный индекс исходника
        # (Index("ix_hr_pmos_status", "status")) -> db_index=True на поле.
        indexes = [models.Index(fields=["status"], name="ix_hr_pmos_status")]

    def __str__(self) -> str:
        return f"<PMO(id={self.id}, code='{self.code}', status='{self.status}')>"


class PMODepartmentRole(models.TextChoices):
    OWNER = "owner", "Владелец"
    STAKEHOLDER = "stakeholder", "Стейкхолдер"
    SUPPORT = "support", "Поддержка"


class PMODepartment(models.Model):
    """Связь PMO-отдел — порт models/pmo.py::PMODepartment.

    Составной PK (``pmo``, ``department``) — оба поля были ``primary_key=True``
    у исходника, без суррогатного id (Django 5.2 ``CompositePrimaryKey``).
    ``pmo`` — ``db_index=False``: составной PK уже покрывает эту колонку
    ЛЕВЫМ префиксом (тот же приём, что PositionWeightAudit.position выше),
    отдельный btree-индекс поверх был бы чистым дублем. ``department`` —
    НЕ левый префикс композитного PK -> обычный авто-индекс Django FK
    оставлен (правило брифа: db_index=False только когда составной
    индекс/unique покрывает колонку левым префиксом, иначе — авто-индекс).
    """

    pmo = models.ForeignKey(PMO, on_delete=models.CASCADE, related_name="pmo_departments", db_index=False)
    department = models.ForeignKey(Department, on_delete=models.CASCADE, related_name="pmo_departments")
    role = models.CharField(
        max_length=20,
        choices=PMODepartmentRole.choices,
        default=PMODepartmentRole.OWNER,
        db_default=PMODepartmentRole.OWNER.value,
    )

    pk = models.CompositePrimaryKey("pmo", "department")

    class Meta:
        verbose_name = "Отдел проектного офиса"
        verbose_name_plural = "Отделы проектного офиса"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(role__in=list(PMODepartmentRole.values)),
                name="ck_pmo_dept_role",
            ),
        ]

    def __str__(self) -> str:
        return f"<PMODepartment(pmo_id={self.pmo_id}, department_id={self.department_id})>"


class PMOPosition(models.Model):
    """Требуемая/рекомендуемая должность PMO — порт models/pmo.py::PMOPosition.

    Составной PK (``pmo``, ``position``) — та же схема, что и PMODepartment
    выше. ``pmo`` — ``db_index=False`` (левый префикс композитного PK);
    ``position`` — обычный авто-индекс Django FK (не покрыт левым префиксом).
    Никаких CheckConstraint/явных индексов в исходнике сверх составного PK.
    """

    pmo = models.ForeignKey(PMO, on_delete=models.CASCADE, related_name="pmo_positions", db_index=False)
    position = models.ForeignKey(Position, on_delete=models.CASCADE, related_name="pmo_positions")
    is_required = models.BooleanField(default=False, db_default=False)
    headcount = models.IntegerField(default=1, db_default=1)

    pk = models.CompositePrimaryKey("pmo", "position")

    class Meta:
        verbose_name = "Должность проектного офиса"
        verbose_name_plural = "Должности проектного офиса"

    def __str__(self) -> str:
        return f"<PMOPosition(pmo_id={self.pmo_id}, position_id={self.position_id})>"


class PMOMembershipType(models.TextChoices):
    PERMANENT = "permanent", "Постоянное"
    ASSIGNED = "assigned", "Назначенное"
    CONSULTING = "consulting", "Консультационное"


class PMOMember(models.Model):
    """Членство сотрудника в PMO — порт models/pmo.py::PMOMember.

    НЕ наследует HrBase (исходник — ``Base``, не ``BaseModel``): ни
    created_at, ни updated_at. Суррогатный ``id`` — обычный дефолтный
    AutoField Django (исходник тоже несёт явный autoincrement integer PK,
    просто без HrBase). ``pmo``/``employee`` — обычные (не составные) FK,
    оставлены с дефолтным авто-индексом Django: исходник несёт РОВНО те же
    два одиночных индекса явно (``Index("ix_hr_pmo_members_pmo", "pmo_id")``,
    ``Index("ix_hr_pmo_members_employee", "employee_id")``) — авто-индекс FK
    воспроизводит их без доп. пометок (та же логика, что Position.department/
    Employee.department/position и весь остальной файл).

    Частичные уникальные индексы (``postgresql_where=...`` исходника) —
    ``UniqueConstraint(condition=Q(...))``:
      * ``ux_hr_pmo_members_open_employee`` — не более ОДНОГО открытого
        (``to_date IS NULL``) членства сотрудника в одном PMO;
      * ``ux_hr_pmo_members_open_primary`` — не более ОДНОГО открытого
        первичного (``is_primary AND to_date IS NULL``) членства на PMO.
    """

    pmo = models.ForeignKey(PMO, on_delete=models.CASCADE, related_name="members")
    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="pmo_memberships")
    membership_type = models.CharField(
        max_length=20,
        choices=PMOMembershipType.choices,
        default=PMOMembershipType.PERMANENT,
        db_default=PMOMembershipType.PERMANENT.value,
    )
    position_in_pmo = models.CharField(max_length=200, null=True, blank=True)
    from_date = models.DateField()
    to_date = models.DateField(null=True, blank=True)
    allocation_percent = models.SmallIntegerField(default=100, db_default=100)
    is_primary = models.BooleanField(default=False, db_default=False)

    class Meta:
        verbose_name = "Участник проектного офиса"
        verbose_name_plural = "Участники проектных офисов"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(membership_type__in=list(PMOMembershipType.values)),
                name="ck_pmo_member_type",
            ),
            models.CheckConstraint(
                condition=models.Q(allocation_percent__gte=0) & models.Q(allocation_percent__lte=100),
                name="ck_pmo_member_allocation_pct",
            ),
            models.CheckConstraint(
                condition=models.Q(to_date__isnull=True) | models.Q(to_date__gte=models.F("from_date")),
                name="ck_pmo_member_dates",
            ),
            models.UniqueConstraint(
                fields=["pmo", "employee"],
                condition=models.Q(to_date__isnull=True),
                name="ux_hr_pmo_members_open_employee",
            ),
            models.UniqueConstraint(
                fields=["pmo"],
                condition=models.Q(is_primary=True, to_date__isnull=True),
                name="ux_hr_pmo_members_open_primary",
            ),
        ]

    def __str__(self) -> str:
        return (f"<PMOMember(id={self.id}, pmo_id={self.pmo_id}, "
                f"employee_id={self.employee_id})>")


# ═══════════════════════════════════════════════════════════════════════════
#  final: ShareableLink + ShareLinkAudit + DepartmentFileFolder +
#  DepartmentFile — порт services/hr/app/models/{shareable_link,
#  department_file}.py. Последний под-модуль домена hr.
# ═══════════════════════════════════════════════════════════════════════════


class ShareLinkType(models.TextChoices):
    ONE_TIME = "one_time", "Одноразовая"
    TIME_LIMITED = "time_limited", "Ограничена по времени"
    PERMANENT_WITH_EXPIRY = "permanent_with_expiry", "Постоянная с истечением"


class ShareLinkLanguage(models.TextChoices):
    RU = "ru", "Русский"
    EN = "en", "Английский"


class ShareLinkTargetType(models.TextChoices):
    ORG = "org", "Оргструктура"
    EMPLOYEE = "employee", "Карточка сотрудника"


class ShareableLink(models.Model):
    """Публичная ссылка доступа к оргдереву/карточке сотрудника — порт
    services/hr/app/models/shareable_link.py::ShareableLink.

    Таблица — дефолтное имя Django: hr_shareablelink (не hr_shareable_links
    исходника, решение D2, как и весь остальной файл). D5-подобное решение:
    наследует голый ``models.Model``, а НЕ ``HrBase`` — исходник наследует
    ``Base`` напрямую (НЕ ``BaseModel``): есть только ``created_at``
    (``server_default=func.now()``), НЕТ ``updated_at`` — мутации полей
    (``opened_at``/``used_at``/``revoked_at``/``is_active``) в исходнике
    точечные, без общего "последнее изменение".

    ``id`` — UUID PK; у исходника ``server_default=text("gen_random_uuid()")``
    (генерация на стороне БД). Порт использует КЛИЕНТСКИЙ
    ``default=uuid.uuid4`` — тот же осознанный отход от буквальной формы, что
    уже сделан для ``apps.media_files.models.FileMetadata.id`` (тоже UUID PK
    исходника с server-side генерацией в SQLAlchemy): не заводим здесь
    Postgres-специфичную ``gen_random_uuid()``-обвязку там, где в кодовой базе
    уже есть работающий прецедент с тем же практическим эффектом —
    гарантированно уникальный UUID при каждой вставке, включая мимо ORM
    (Python генерирует его до INSERT).

    ``token`` — legacy plaintext-колонка исходника (``nullable``, новые
    строки её не заполняют — ``token=None`` при создании); переносится как
    есть, только ради формы, порт никогда её не читает.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    token = models.CharField(max_length=64, null=True, blank=True)
    token_hash = models.CharField(max_length=64, unique=True)
    created_by_user_id = models.IntegerField(db_index=True)
    label = models.CharField(max_length=200, null=True, blank=True)
    viewer_label = models.CharField(max_length=64, null=True, blank=True)
    watermark_text = models.CharField(max_length=128, null=True, blank=True)
    max_level = models.IntegerField(default=3, db_default=3)
    default_language = models.CharField(
        max_length=2,
        choices=ShareLinkLanguage.choices,
        default=ShareLinkLanguage.RU,
        db_default=ShareLinkLanguage.RU.value,
    )
    visible_units = models.JSONField(null=True, blank=True)
    link_type = models.CharField(
        max_length=30,
        choices=ShareLinkType.choices,
        default=ShareLinkType.ONE_TIME,
        db_default=ShareLinkType.ONE_TIME.value,
    )
    expires_at = models.DateTimeField(null=True, blank=True)
    opened_at = models.DateTimeField(null=True, blank=True)
    opened_by_ip = models.CharField(max_length=45, null=True, blank=True)
    used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True, db_default=True, db_index=True)
    # 'org' (весь оргчарт) | 'employee' (одна карточка). Дефолт 'org' сохраняет
    # legacy-строки без изменений после бэкафилла колонки (комментарий исходника).
    target_type = models.CharField(
        max_length=16,
        choices=ShareLinkTargetType.choices,
        default=ShareLinkTargetType.ORG,
        db_default=ShareLinkTargetType.ORG.value,
    )
    # Обязателен при target_type='employee'. Без FK — ссылка должна пережить
    # soft-delete сотрудника; consume-путь резолвит лениво и отдаёт 410, если
    # сотрудник исчез (буквальный порт комментария исходника).
    target_employee_id = models.IntegerField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(db_default=Now())

    class Meta:
        verbose_name = "Публичная ссылка"
        verbose_name_plural = "Публичные ссылки"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(link_type__in=list(ShareLinkType.values)),
                name="ck_link_type",
            ),
            models.CheckConstraint(condition=models.Q(max_level__gte=1), name="ck_link_max_level"),
            models.CheckConstraint(
                condition=models.Q(default_language__in=list(ShareLinkLanguage.values)),
                name="ck_share_link_default_language",
            ),
            models.CheckConstraint(
                condition=models.Q(target_type__in=list(ShareLinkTargetType.values)),
                name="ck_share_link_target_type",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(target_type=ShareLinkTargetType.ORG, target_employee_id__isnull=True)
                    | models.Q(target_type=ShareLinkTargetType.EMPLOYEE, target_employee_id__isnull=False)
                ),
                name="ck_share_link_target_consistency",
            ),
        ]

    def __str__(self) -> str:
        return f"<ShareableLink(id={self.id}, type='{self.link_type}', active={self.is_active})>"


class ShareLinkAuditAction(models.TextChoices):
    OPEN = "open", "Открыта"
    DENIED_REVOKED = "denied_revoked", "Отказ: отозвана"
    DENIED_EXPIRED = "denied_expired", "Отказ: истекла"
    DENIED_USED = "denied_used", "Отказ: уже использована"
    DENIED_UNKNOWN = "denied_unknown", "Отказ: неизвестный токен"
    REVOKED = "revoked", "Отозвана"
    CREATED = "created", "Создана"


class ShareLinkAudit(models.Model):
    """Аппенд-лог событий шаринговой ссылки — порт
    services/hr/app/models/shareable_link.py::ShareLinkAudit.

    Таблица — дефолтное имя Django: hr_sharelinkaudit (не hr_share_link_audit
    исходника, решение D2). НЕ наследует HrBase — у исходника собственный
    ``occurred_at`` (``server_default=func.now()``) вместо привычного
    created_at, апдейтов нет вовсе (INSERT-only, докстринг исходника это
    прямо оговаривает: never UPDATE or DELETE).

    ``link`` — ``db_index=False``: составной
    ``Index("ix_share_link_audit_link", "link_id", "occurred_at")`` —
    единственный индекс исходника на этой таблице, покрывает ``link_id``
    своим левым префиксом (тот же приём, что ``PositionWeightAudit.position``/
    ``TimeEntry.employee`` выше в этом файле) — отдельный btree от
    дефолтного Django FK-индекса был бы дублем; исходник тоже не
    индексирует ``link_id`` отдельно (``ForeignKey(...)`` без
    ``index=True``).
    """

    id = models.BigAutoField(primary_key=True)
    link = models.ForeignKey(
        ShareableLink, on_delete=models.CASCADE, related_name="audit_entries", db_index=False,
    )
    action = models.CharField(max_length=20, choices=ShareLinkAuditAction.choices)
    occurred_at = models.DateTimeField(db_default=Now())
    ip = models.CharField(max_length=45, null=True, blank=True)
    user_agent = models.TextField(null=True, blank=True)
    reason = models.CharField(max_length=64, null=True, blank=True)

    class Meta:
        verbose_name = "Обращение по ссылке"
        verbose_name_plural = "Журнал публичных ссылок"
        indexes = [models.Index(fields=["link", "occurred_at"])]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(action__in=list(ShareLinkAuditAction.values)),
                name="ck_share_link_audit_action",
            ),
        ]

    def __str__(self) -> str:
        return f"<ShareLinkAudit(id={self.id}, link_id={self.link_id}, action='{self.action}')>"


class DepartmentFileFolder(HrBase):
    """Пользовательская папка внутри файлового пространства отдела — порт
    services/hr/app/models/department_file.py::DepartmentFileFolder.

    Таблица — дефолтное имя Django: hr_departmentfilefolder (не
    hr_department_file_folders исходника, решение D2). Наследует HrBase —
    исходник наследует BaseModel (created_at/updated_at), как Document/
    EmployeeCard выше.

    ``department`` — ``db_index=False``: составной
    ``UniqueConstraint(department, name)`` (порт
    ``uq_hr_department_file_folders_department_name``) покрывает
    ``department_id`` своим левым префиксом — отдельный btree от
    дефолтного Django FK-индекса был бы дублем поверх уникального индекса
    составного ограничения (тот же приём, что ``TimeEntry.employee``/
    ``PositionWeightAudit.position`` выше в этом файле). Исходник
    ДОПОЛНИТЕЛЬНО несёт явный одиночный ``index=True`` на этой же колонке
    ПОВЕРХ составного UniqueConstraint (две структуры на одном столбце) —
    та же странность исходника, что у ``PMO.code`` выше, не воспроизводим
    байт-в-байт.
    """

    department = models.ForeignKey(
        Department, on_delete=models.CASCADE, related_name="file_folders", db_index=False,
    )
    name = models.CharField(max_length=255)
    created_by_user_id = models.IntegerField(null=True, blank=True, db_index=True)
    created_by_name = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        verbose_name = "Папка файлов отдела"
        verbose_name_plural = "Папки файлов отделов"
        constraints = [
            models.UniqueConstraint(
                fields=["department", "name"],
                name="uq_hr_department_file_folders_department_name",
            ),
        ]

    def __str__(self) -> str:
        return (f"<DepartmentFileFolder(id={self.id}, department_id={self.department_id}, "
                f"name='{self.name}')>")


class DepartmentFile(HrBase):
    """Файл отдела — метаданные (байты хранятся в media_files через
    ``apps.media_files.interface``, scope ``hr_department``) — порт
    services/hr/app/models/department_file.py::DepartmentFile.

    Таблица — дефолтное имя Django: hr_departmentfile (не
    hr_department_files исходника, решение D2). ``department``/
    ``file_folder`` оба несут явный ``index=True`` в исходнике САМИ ПО
    СЕБЕ (не покрыты никаким составным индексом здесь, в отличие от
    ``DepartmentFileFolder.department`` выше) — оставлены с дефолтным
    Django FK-индексом (``db_index=True`` неявно).

    ``media_file_id`` — строковый UUID
    ``apps.media_files.models.FileMetadata.id`` (НЕ FK — межаппные FK
    запрещены, тот же приём, что ``Document.file_path``/``Employee.avatar_url``
    выше: файловый бэкенд — отдельная аппка, апелляция только через
    ``apps.media_files.interface``).
    """

    department = models.ForeignKey(
        Department, on_delete=models.CASCADE, related_name="files",
    )
    file_folder = models.ForeignKey(
        DepartmentFileFolder, null=True, blank=True, on_delete=models.SET_NULL, related_name="files",
    )
    media_file_id = models.CharField(max_length=64, db_index=True)
    name = models.CharField(max_length=512)
    file_url = models.CharField(max_length=1024)
    file_size = models.BigIntegerField(default=0, db_default=0)
    mime_type = models.CharField(
        max_length=255, default="application/octet-stream", db_default="application/octet-stream",
    )
    uploaded_by_user_id = models.IntegerField(null=True, blank=True, db_index=True)
    uploaded_by_name = models.CharField(max_length=255, null=True, blank=True)
    description = models.TextField(default="", db_default="")

    class Meta:
        verbose_name = "Файл отдела"
        verbose_name_plural = "Файлы отделов"

    def __str__(self) -> str:
        return f"<DepartmentFile(id={self.id}, department_id={self.department_id}, name='{self.name}')>"


class DepartmentFileShareKind(models.TextChoices):
    USER = "user", "Сотруднику"
    LINK = "link", "Ссылка"


class DepartmentFileShareAudience(models.TextChoices):
    MEMBERS = "members", "Только сотрудникам"
    ANYONE = "anyone", "Любому"


class DepartmentFileShare(models.Model):
    """Доступ к одному файлу отдела «на чтение» — сотруднику или ссылкой
    (волна 2, R2.3а, спека §2.3 п.1).

    Голый ``models.Model``, а не ``HrBase``: ``updated_at`` не нужен, как у
    ``ShareableLink``. ``file`` — ``SET_NULL``: удаление файла не стирает
    журнал выдач, а ссылка после него отвечает тем же 404, что и
    неизвестная (G-19); ``file_name`` и ``department_id`` — снимки на
    момент выдачи (у доступа удалённого файла другого отдела нет).

    «Действует» = ``revoked_at IS NULL AND expires_at > <сейчас> AND
    file_id IS NOT NULL``; «сейчас» — ``timezone.now()`` из Python, а не
    ``Now()`` базы (спека §2.3 п.1). Уникальности «один действующий доступ на
    (файл, человек)» в БД нет — она зависит от времени; выдачи сериализует
    ``select_for_update`` строки файла (п.5).

    Ссылка: в базе только ``token_hash`` (SHA-256 hex), сырой токен
    отдаётся один раз в ответе создания (G-18).
    """

    id = models.BigAutoField(primary_key=True)
    file = models.ForeignKey(
        DepartmentFile, null=True, blank=True, on_delete=models.SET_NULL, related_name="shares",
    )
    file_name = models.CharField(max_length=512)
    department_id = models.IntegerField(db_index=True)
    kind = models.CharField(max_length=8, choices=DepartmentFileShareKind.choices)
    user_id = models.IntegerField(null=True, blank=True)
    audience = models.CharField(
        max_length=16, choices=DepartmentFileShareAudience.choices, null=True, blank=True,
    )
    token_hash = models.CharField(max_length=64, null=True, blank=True, unique=True)
    created_by_user_id = models.IntegerField()
    created_by_name = models.CharField(max_length=255, default="", blank=True)
    created_at = models.DateTimeField(db_default=Now())
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by_user_id = models.IntegerField(null=True, blank=True)
    download_count = models.IntegerField(default=0, db_default=0)

    class Meta:
        verbose_name = "Доступ к файлу отдела"
        verbose_name_plural = "Доступы к файлам отделов"
        indexes = [
            models.Index(fields=["user_id", "kind"], name="ix_hr_dfshare_user_kind"),
        ]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(kind__in=list(DepartmentFileShareKind.values)),
                name="ck_hr_dfshare_kind",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(audience__isnull=True)
                    | models.Q(audience__in=list(DepartmentFileShareAudience.values))
                ),
                name="ck_hr_dfshare_audience",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(kind=DepartmentFileShareKind.USER, user_id__isnull=False,
                             token_hash__isnull=True, audience__isnull=True)
                    | models.Q(kind=DepartmentFileShareKind.LINK, user_id__isnull=True,
                               token_hash__isnull=False, audience__isnull=False)
                ),
                name="ck_hr_dfshare_kind_consistency",
            ),
        ]

    def __str__(self) -> str:
        return f"<DepartmentFileShare(id={self.id}, file_id={self.file_id}, kind='{self.kind}')>"


class DepartmentFileShareAction(models.TextChoices):
    CREATED = "created", "Выдан"
    EXTENDED = "extended", "Продлён"
    OPENED = "opened", "Открыт"
    DENIED = "denied", "Отказ"
    REVOKED = "revoked", "Отозван"


class DepartmentFileShareEvent(models.Model):
    """Журнал доступа к файлу отдела — только вставка (спека §2.3 п.2).

    Код не делает ``update``/``delete``; триггера БД нет — журнал оргссылок
    (``ShareLinkAudit``) живёт так же. ``share`` — ``PROTECT``: строку
    доступа с событиями удалить нельзя. ``actor_user_id`` пуст у анонима,
    ``ip``/``user_agent`` — из ``audit`` ручки (``X-Real-IP``, без
    ``X-Forwarded-For``), пусты у вызова из кода. ``reason`` —
    ``inline``/``attachment`` у ``opened``, причина отказа у ``denied``.
    """

    id = models.BigAutoField(primary_key=True)
    share = models.ForeignKey(
        DepartmentFileShare, on_delete=models.PROTECT, related_name="events", db_index=False,
    )
    action = models.CharField(max_length=16, choices=DepartmentFileShareAction.choices)
    occurred_at = models.DateTimeField(db_default=Now())
    actor_user_id = models.IntegerField(null=True, blank=True)
    ip = models.CharField(max_length=45, null=True, blank=True)
    user_agent = models.CharField(max_length=1024, null=True, blank=True)
    reason = models.CharField(max_length=64, null=True, blank=True)

    class Meta:
        verbose_name = "Событие доступа к файлу отдела"
        verbose_name_plural = "Журнал доступа к файлам отделов"
        indexes = [
            models.Index(fields=["share", "occurred_at"], name="ix_hr_dfshare_event_share"),
        ]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(action__in=list(DepartmentFileShareAction.values)),
                name="ck_hr_dfshare_event_action",
            ),
        ]

    def __str__(self) -> str:
        return (f"<DepartmentFileShareEvent(id={self.id}, share_id={self.share_id}, "
                f"action='{self.action}')>")


class IdentityChangeRequest(HrBase):
    """Заявка на изменение идентичности в аккаунте (спека §6.1).

    Копия идентичности в Employee не является источником правды (спека
    2026-05-29 §6), поэтому кадровая правка не пишется в строку сотрудника, а
    живёт здесь, пока её не подтвердят. Заявка ЗАМЕНЯЕТ запись, а не
    сопровождает её: если бы значение сначала легло в копию, копия разъехалась
    бы с владельцем ровно на то время, пока заявка ждёт решения — то есть
    ровно то состояние, которое всё это должно устранять.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Ожидает подтверждения"
        APPLIED = "applied", "Применена"
        REJECTED = "rejected", "Отклонена"

    class Source(models.TextChoices):
        HR_FORM = "hr_form", "Правка в карточке"
        NIGHTLY = "nightly", "Найдено ночной сверкой"

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="identity_requests",
    )
    # D7: связь с apps.users — обычный int, а НЕ межаппный FK.
    user_id = models.IntegerField()
    status = models.CharField(
        max_length=16, choices=Status.choices,
        default=Status.PENDING, db_default=Status.PENDING.value,
    )
    source = models.CharField(
        max_length=16, choices=Source.choices,
        default=Source.HR_FORM, db_default=Source.HR_FORM.value,
    )
    created_by = models.IntegerField(null=True, blank=True)
    decided_by = models.IntegerField(null=True, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    decision_note = models.TextField(null=True, blank=True)

    class Meta:
        verbose_name = "Заявка на изменение профиля"
        verbose_name_plural = "Заявки на изменение профиля"
        constraints = [
            # Частичный уникальный индекс, а не просто unique: три триггера
            # (правка карточки, правка профиля, ночная сверка) иначе наплодят
            # соседних заявок на одно расхождение, и подтверждающий будет
            # закрывать их по одной. Закрытые заявки повторам не мешают.
            models.UniqueConstraint(
                fields=["employee"],
                condition=models.Q(status="pending"),
                name="uq_identity_request_one_pending_per_employee",
            ),
        ]

    def __str__(self) -> str:
        return f"<IdentityChangeRequest(id={self.id}, employee_id={self.employee_id}, status='{self.status}')>"


class IdentityChangeRequestField(HrBase):
    """Строка заявки: одно поле, что предлагают и что было в аккаунте.

    ``account_value_at_request`` — СНИМОК на момент подачи. Текущее значение
    аккаунта не хранится, а читается живым при открытии карточки: расхождение
    снимка с живым и означает, что владелец успел измениться, пока заявка
    ждала, — подтверждающий обязан это увидеть, иначе вслепую откатит чужую
    свежую правку.
    """

    class Decision(models.TextChoices):
        APPLY = "apply", "Применить"
        REJECT = "reject", "Отклонить"

    request = models.ForeignKey(
        IdentityChangeRequest, on_delete=models.CASCADE, related_name="fields",
    )
    field = models.CharField(max_length=32)
    proposed_value = models.TextField(null=True, blank=True)
    account_value_at_request = models.TextField(null=True, blank=True)
    decision = models.CharField(
        max_length=8, choices=Decision.choices, null=True, blank=True,
    )

    class Meta:
        verbose_name = "Поле заявки на изменение профиля"
        verbose_name_plural = "Поля заявок на изменение профиля"
        constraints = [
            models.UniqueConstraint(
                fields=["request", "field"], name="uq_identity_request_field",
            ),
        ]

    def __str__(self) -> str:
        return f"<IdentityChangeRequestField(request_id={self.request_id}, field='{self.field}')>"


class IdentityApprover(HrBase):
    """Кто подтверждает заявки — одна строка на всю платформу (спека §6.2).

    Singleton через CheckConstraint на pk: подтверждающий запрошен ровно один,
    и вторая строка означала бы неопределённость, кто из них главный. Пустая
    таблица — законное состояние: тогда подтверждает руководитель отдела
    сотрудника, а админ платформы может решать всегда и сверх этой лестницы.
    """

    id = models.IntegerField(primary_key=True, default=1)
    user_id = models.IntegerField(null=True, blank=True)
    updated_by = models.IntegerField(null=True, blank=True)

    class Meta:
        verbose_name = "Подтверждающий изменения профиля"
        verbose_name_plural = "Подтверждающий изменения профиля"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(id=1), name="ck_identity_approver_singleton",
            ),
        ]

    def __str__(self) -> str:
        return f"<IdentityApprover(user_id={self.user_id})>"


class VacationSchedule(signoff.Approvable, HrBase):
    """Годовой график отпусков — строка 10, часть а матрицы HR-FRM-004.

    Согласуется ЦЕЛИКОМ: график утверждают раз в год на всю компанию, и
    согласовать половину графика нельзя — в этом и смысл контейнера. Строки
    (``VacationScheduleLine``) поэтому НЕ являются предметом согласования и
    в реестре не регистрируются.

    Отдельное заявление на отпуск (``LeaveRequest``) — другой предмет с
    другим маршрутом: график планирует год вперёд, заявление отпускает
    человека на конкретные даты. Документ соединяет их в одной строке, но
    это две разные процедуры (решение заказчика 2).
    """

    SIGNOFF_SUBJECT_TYPE = "hr.vacation_schedule"

    year = models.IntegerField(unique=True)
    basis = models.CharField(max_length=255, default="", db_default="")
    comment = models.TextField(default="", db_default="")

    class Meta:
        verbose_name = "График отпусков"
        verbose_name_plural = "Графики отпусков"

    def __str__(self) -> str:
        return f"<VacationSchedule(id={self.id}, year={self.year})>"


class VacationScheduleLine(HrBase):
    """Строка годового графика отпусков — период отпуска одного сотрудника.

    Обычная ``HrBase``-модель: БЕЗ ``signoff.Approvable``, БЕЗ
    ``SIGNOFF_SUBJECT_TYPE``. Предметом согласования является график
    целиком (``VacationSchedule``, см. её докстринг) — согласовать
    отдельную строку в отрыве от остального графика нельзя, поэтому строка
    не регистрируется в ``SUBJECT_MODELS``/``SUBJECT_SPECS``.

    ``days`` не хранится, как и у ``LeaveRequest``/``BusinessTrip`` — число
    дней строки считается запросом в ``approval_hooks`` вместе с фактами
    всего графика, а не полем на модели: хранимое разъехалось бы с датами
    при первой же правке.
    """

    schedule = models.ForeignKey(
        VacationSchedule, on_delete=models.CASCADE, related_name="lines")
    employee = models.ForeignKey(
        Employee, on_delete=models.PROTECT, related_name="vacation_schedule_lines")
    date_from = models.DateField()
    date_to = models.DateField()

    class Meta:
        verbose_name = "Строка графика отпусков"
        verbose_name_plural = "Строки графика отпусков"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(date_to__gte=models.F("date_from")),
                name="ck_vacationscheduleline_dates",
            ),
        ]

    def __str__(self) -> str:
        return (f"<VacationScheduleLine(id={self.id}, "
                f"schedule_id={self.schedule_id}, employee_id={self.employee_id})>")


class PolicyKind(models.TextChoices):
    REGULATION = "regulation", "Положение"
    POLICY = "policy", "Политика"
    INSTRUCTION = "instruction", "Инструкция"
    ORDER = "order", "Приказ"


class Policy(signoff.Approvable, HrBase):
    """Локальный нормативный акт — строка 3 матрицы HR-FRM-004.

    Своя модель, а не ``Document``: тот привязан к СОТРУДНИКУ
    (``Document.employee``), а политика компании ничьей карточке не
    принадлежит. Переиспользовать его значило бы завести «документ ничей» и
    сломать смысл поля.

    Примечание документа к строке 3 — «Юр. экспертиза — юрконсультант»:
    это этап маршрута, а не поле модели; здесь он не отражается ничем, и
    это правильно — состав согласующих настраивается, а не зашивается.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.policy"

    kind = models.CharField(max_length=16, choices=PolicyKind.choices,
                            default=PolicyKind.POLICY, db_default=PolicyKind.POLICY.value)
    title = models.CharField(max_length=255)
    version = models.CharField(max_length=32)
    effective_from = models.DateField()
    file_key = models.CharField(max_length=500, default="", db_default="")
    comment = models.TextField(default="", db_default="")

    class Meta:
        verbose_name = "Локальный нормативный акт"
        verbose_name_plural = "Локальные нормативные акты"
        constraints = [
            models.UniqueConstraint(fields=["kind", "version"], name="uq_policy_version"),
        ]


class JobDescription(signoff.Approvable, HrBase):
    """Должностная инструкция — строка 4 матрицы HR-FRM-004.

    Своя модель, а не поле ``Position.description``: инструкция
    утверждается ВЕРСИЯМИ и живёт своей историей, а описание должности —
    редактируемый текст карточки, который правят когда угодно и без
    согласования.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.job_description"

    position = models.ForeignKey(
        Position, on_delete=models.CASCADE, related_name="job_descriptions")
    version = models.CharField(max_length=32)
    effective_from = models.DateField()
    body = models.TextField(default="", db_default="")
    file_key = models.CharField(max_length=500, default="", db_default="")

    class Meta:
        verbose_name = "Должностная инструкция"
        verbose_name_plural = "Должностные инструкции"
        constraints = [
            models.UniqueConstraint(fields=["position", "version"],
                                    name="uq_job_description_version"),
        ]


class OrgChangeKind(models.TextChoices):
    CREATE_UNIT = "create_unit", "Создать подразделение"
    RENAME_UNIT = "rename_unit", "Переименовать подразделение"
    MOVE_UNIT = "move_unit", "Перенести подразделение"
    CLOSE_UNIT = "close_unit", "Закрыть подразделение"
    CREATE_POSITION = "create_position", "Ввести должность"
    CLOSE_POSITION = "close_position", "Сократить должность"
    OTHER = "other", "Другое"


class OrgChangeRequest(signoff.Approvable, HrBase):
    """Заявка на изменение оргструктуры — строка 1 матрицы HR-FRM-004.

    Согласовать «дерево» нельзя: у дерева нет ни версии, ни момента. Эта
    модель — приказ: что меняем, с какой даты, кто инициатор, чем
    обосновано. После утверждения изменение вносит кадровик руками, и
    автоматического применения тут нет намеренно (решение 6 плана блока G):
    применение диффа оргструктуры — отдельный крупный проект, а
    «полуавтомат», молча правящий дерево по текстовому описанию, опаснее
    ручной работы.

    ``description`` — что именно меняется, словами. Это не слабость модели,
    а её честная граница: поля, достаточного для машинного применения
    любого из семи видов изменений, не существует.
    """

    SIGNOFF_SUBJECT_TYPE = "hr.org_change"

    kind = models.CharField(max_length=20, choices=OrgChangeKind.choices,
                            default=OrgChangeKind.OTHER, db_default=OrgChangeKind.OTHER.value)
    department = models.ForeignKey(
        Department, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="org_change_requests")
    description = models.TextField()
    headcount_delta = models.IntegerField(default=0, db_default=0)
    effective_date = models.DateField()

    class Meta:
        verbose_name = "Заявка на изменение оргструктуры"
        verbose_name_plural = "Заявки на изменение оргструктуры"

    def __str__(self) -> str:
        return f"<OrgChangeRequest(id={self.id}, kind='{self.kind}', department_id={self.department_id})>"


# ═══════════════════════════════════════════════════════════════════════════
#  Личное дело сотрудника — реквизиты дела и учёт его документов.
#  Перечень документов — apps/hr/personnel_file/catalog.py; файлы лежат в
#  apps.files (владелец ``hr.employee``), здесь — только то, чего у файловой
#  подсистемы нет: номер дела, категории сотрудника, отметки, реквизиты
#  документа для описи.
# ═══════════════════════════════════════════════════════════════════════════

class PersonnelFile(HrBase):
    """Реквизиты личного дела — одна строка на сотрудника.

    Строки может и не быть: дело «существует» с первого документа, а строка
    появляется, когда кадровик впервые задаёт номер, категории или отметку.
    Сервис читает её через ``.first()`` и отвечает умолчаниями.

    ``number`` — индекс дела по номенклатуре и в Журнале учёта личных дел;
    ``NULL`` у незаданного, поэтому уникальность не мешает делам без номера.
    ``categories`` — коды ``catalog.CATEGORIES``: категория включает свои
    пункты блока 2 (МОЛ — договор о материальной ответственности и т.д.).
    ``marks`` — отметки без файла, ``{код пункта: ISO-дата}``.

    Даты закрытия и передачи в архив — ручные действия кадровика: увольнение
    дело не закрывает само (решение 11 блока G — у согласований кадровых
    предметов нет автоматических эффектов, кроме кадровой истории приказа).
    Пары ``opened_at``/``closed_at`` нет в ``htqweb.date_rules.DATE_PAIRS``,
    поэтому и ограничения ``ck_*dates`` нет — порядок дат проверяет сервис.
    """

    employee = models.OneToOneField(
        Employee, on_delete=models.CASCADE, related_name="personnel_file", db_index=False,
    )
    number = models.CharField(max_length=64, null=True, blank=True, unique=True)
    opened_at = models.DateField(null=True, blank=True)
    closed_at = models.DateField(null=True, blank=True)
    handed_to_archive_at = models.DateField(null=True, blank=True)
    categories = models.JSONField(default=list, db_default=[])
    marks = models.JSONField(default=dict, db_default={})
    note = models.TextField(default="", db_default="", blank=True)

    class Meta:
        verbose_name = "Личное дело"
        verbose_name_plural = "Личные дела"

    def __str__(self) -> str:
        return f"<PersonnelFile(employee_id={self.employee_id}, number={self.number!r})>"


class PersonnelFileEntry(HrBase):
    """Документ личного дела глазами описи (Прил. 28 Правил № 236).

    Сам файл — документ ``apps.files`` (``file_document_id`` — его
    ``document_id`` строкой; межаппный FK запрещён). Строку заводит колбэк
    владельца на загрузке документа и снимает на его удалении
    (``apps/hr/file_owners.py``), а дату, номер документа и число листов
    кадровик правит сам: дата загрузки скана — не дата документа, а опись
    идёт в хронологии документов (п. 177 Правил № 236).

    ``extracted_at`` — документ временного хранения изъят из дела перед
    сдачей в архив (``catalog.Item.archive_extract``).

    ``title`` — заголовок документа в описи («Справка с места жительства»);
    пусто — название пункта перечня. Перенос старого реестра кладёт сюда
    название документа оттуда.
    """

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="personnel_file_entries",
    )
    file_document_id = models.CharField(max_length=64)
    item_code = models.CharField(max_length=64)
    title = models.CharField(max_length=500, default="", db_default="", blank=True)
    doc_date = models.DateField(null=True, blank=True)
    doc_number = models.CharField(max_length=128, default="", db_default="", blank=True)
    sheets = models.PositiveIntegerField(null=True, blank=True)
    extracted_at = models.DateField(null=True, blank=True)

    class Meta:
        verbose_name = "Документ личного дела"
        verbose_name_plural = "Документы личных дел"
        constraints = [
            models.UniqueConstraint(fields=["file_document_id"],
                                    name="uq_personnel_file_entry_document"),
        ]

    def __str__(self) -> str:
        return (f"<PersonnelFileEntry(employee_id={self.employee_id}, "
                f"item={self.item_code!r}, document={self.file_document_id})>")


class MilitaryStatus(models.TextChoices):
    LIABLE = "liable", "Военнообязанный"
    CONSCRIPT = "conscript", "Призывник"
    NOT_LIABLE = "not_liable", "Не состоит на воинском учёте"


class MilitaryRecord(HrBase):
    """Сведения о воинском учёте — раздел личной карточки Т-2.

    Юрлица ведут воинский учёт по личным карточкам Т-2 (Правила воинского
    учёта, Приказ МО РК № 28, п. 71, Приложение 6) на всех работников по
    трудовому договору; у военнообязанных и призывников заполняется раздел
    сведений о воинском учёте. Отдельная модель, а не поля ``EmployeeCard``:
    своё право (узел ``hr.employees.military``, ``access/0031``) — воинский
    учёт ведёт не тот, кто видит паспорт, — и своя строка на сотрудника.

    Поля — строки, а не справочники: формулировки (состав, звание, категория
    годности) переносятся из военного билета как есть, и справочник отстал бы
    от бланка при первой же их правке.
    """

    employee = models.OneToOneField(
        Employee, on_delete=models.CASCADE, related_name="military_record", db_index=False,
    )
    status = models.CharField(
        max_length=16, choices=MilitaryStatus.choices,
        default=MilitaryStatus.NOT_LIABLE, db_default=MilitaryStatus.NOT_LIABLE.value,
    )
    reserve_category = models.CharField(max_length=16, default="", db_default="", blank=True)
    rank = models.CharField(max_length=64, default="", db_default="", blank=True)
    composition = models.CharField(max_length=64, default="", db_default="", blank=True)
    specialty_code = models.CharField(max_length=32, default="", db_default="", blank=True)
    fitness = models.CharField(max_length=32, default="", db_default="", blank=True)
    commissariat = models.CharField(max_length=255, default="", db_default="", blank=True)
    special_registration = models.CharField(max_length=255, default="", db_default="",
                                            blank=True)
    document = models.CharField(max_length=255, default="", db_default="", blank=True)
    removed_at = models.DateField(null=True, blank=True)
    removal_reason = models.CharField(max_length=255, default="", db_default="", blank=True)

    class Meta:
        verbose_name = "Воинский учёт"
        verbose_name_plural = "Воинский учёт"

    def __str__(self) -> str:
        return f"<MilitaryRecord(employee_id={self.employee_id}, status={self.status!r})>"


# ═══════════════════════════════════════════════════════════════════════════
#  Трудовой договор и ЕСУТД (личное дело, этап 3). Скан договора — файл
#  личного дела (пункт ``pf_contract``); здесь — реквизиты и условия договора и
#  отметки о внесении сведений в Единую систему учёта трудовых договоров.
#  Сроки внесения считает ``apps/hr/personnel_file/esutd.py``.
# ═══════════════════════════════════════════════════════════════════════════

class ContractKind(models.TextChoices):
    """Срок трудового договора — ст. 30 ТК РК."""

    INDEFINITE = "indefinite", "На неопределённый срок"
    FIXED_TERM = "fixed_term", "На определённый срок"
    SPECIFIC_WORK = "specific_work", "На время выполнения определённой работы"
    REPLACEMENT = "replacement", "На время замещения временно отсутствующего работника"
    SEASONAL = "seasonal", "На время выполнения сезонной работы"


class EmploymentType(models.TextChoices):
    MAIN = "main", "Основное место работы"
    INTERNAL_PART_TIME = "internal_part_time", "Внутреннее совместительство"
    EXTERNAL_PART_TIME = "external_part_time", "Внешнее совместительство"


class WorkMode(models.TextChoices):
    """Формат работы — ст. 138 ТК РК (дистанционная работа)."""

    ON_SITE = "on_site", "На рабочем месте работодателя"
    REMOTE = "remote", "Дистанционная работа"
    COMBINED = "combined", "Комбинированный формат"


class AmendmentKind(models.TextChoices):
    CHANGE = "change", "Изменение условий"
    EXTENSION = "extension", "Продление срока"
    REINSTATEMENT = "reinstatement", "Восстановление на работе"


class EmploymentContract(HrBase):
    """Трудовой договор сотрудника.

    Договоров у сотрудника может быть несколько: прежний прекращённый и
    новый, основной и внутреннее совместительство. ``signed_at`` — дата
    подписания обеими сторонами: от неё идёт срок внесения в ЕСУТД.
    ``terminated_at`` и ``termination_basis`` — прекращение (дата и статья ТК
    РК); увольнение сотрудника договор само не прекращает, но реестр ЕСУТД
    показывает уволенного с действующим договором как ждущего внесения.

    ``esutd_registered_at``/``esutd_termination_registered_at`` — когда
    сведения о заключении и о прекращении внесены в ЕСУТД (ручная отметка
    кадровика: интеграции с ЕСУТД нет).
    """

    employee = models.ForeignKey(
        Employee, on_delete=models.CASCADE, related_name="employment_contracts",
    )
    number = models.CharField(max_length=64, default="", db_default="", blank=True)
    signed_at = models.DateField()
    start_date = models.DateField()
    kind = models.CharField(max_length=16, choices=ContractKind.choices,
                            default=ContractKind.INDEFINITE,
                            db_default=ContractKind.INDEFINITE.value)
    end_date = models.DateField(null=True, blank=True)
    probation_months = models.PositiveSmallIntegerField(null=True, blank=True)
    employment_type = models.CharField(max_length=24, choices=EmploymentType.choices,
                                       default=EmploymentType.MAIN,
                                       db_default=EmploymentType.MAIN.value)
    work_mode = models.CharField(max_length=16, choices=WorkMode.choices,
                                 default=WorkMode.ON_SITE, db_default=WorkMode.ON_SITE.value)
    esutd_registered_at = models.DateField(null=True, blank=True)
    terminated_at = models.DateField(null=True, blank=True)
    termination_basis = models.CharField(max_length=255, default="", db_default="", blank=True)
    esutd_termination_registered_at = models.DateField(null=True, blank=True)

    class Meta:
        verbose_name = "Трудовой договор"
        verbose_name_plural = "Трудовые договоры"
        constraints = [
            # Пара ``start_date``/``end_date`` — в ``htqweb.date_rules.DATE_PAIRS``.
            models.CheckConstraint(
                condition=models.Q(end_date__isnull=True)
                | models.Q(end_date__gte=models.F("start_date")),
                name="ck_hr_employment_contract_dates"),
        ]

    def __str__(self) -> str:
        return (f"<EmploymentContract(employee_id={self.employee_id}, "
                f"number={self.number!r}, signed_at={self.signed_at})>")


class ContractAmendment(HrBase):
    """Дополнительное соглашение к трудовому договору.

    Продление (``kind=extension``) несёт новую дату окончания —
    ``new_end_date``; договор её не перезаписывает, действующий срок
    договора — дата последнего продления (``contracts.effective_end_date``).
    Восстановление на работе по решению суда или согласительной комиссии
    (``reinstatement``) вносится в ЕСУТД в свой срок — 10 рабочих дней.
    """

    contract = models.ForeignKey(
        EmploymentContract, on_delete=models.CASCADE, related_name="amendments",
    )
    number = models.CharField(max_length=64, default="", db_default="", blank=True)
    signed_at = models.DateField()
    effective_date = models.DateField(null=True, blank=True)
    kind = models.CharField(max_length=16, choices=AmendmentKind.choices,
                            default=AmendmentKind.CHANGE, db_default=AmendmentKind.CHANGE.value)
    subject = models.TextField(default="", db_default="", blank=True)
    new_end_date = models.DateField(null=True, blank=True)
    esutd_registered_at = models.DateField(null=True, blank=True)

    class Meta:
        verbose_name = "Дополнительное соглашение"
        verbose_name_plural = "Дополнительные соглашения"

    def __str__(self) -> str:
        return (f"<ContractAmendment(contract_id={self.contract_id}, "
                f"number={self.number!r}, kind={self.kind!r})>")


# ═══════════════════════════════════════════════════════════════════════════
#  Поощрения без денег (личное дело, этап 4). Денежное поощрение — премия
#  (``Bonus``, согласуется); здесь — благодарности, грамоты, награды, звания.
# ═══════════════════════════════════════════════════════════════════════════

class AwardKind(models.TextChoices):
    GRATITUDE = "gratitude", "Благодарность"
    CERTIFICATE = "certificate", "Почётная грамота"
    GIFT = "gift", "Ценный подарок"
    STATE_AWARD = "state_award", "Государственная награда"
    HONORARY_TITLE = "honorary_title", "Почётное звание"
    ACADEMIC_DEGREE = "academic_degree", "Учёная степень"


#: Виды, при которых личное дело хранится постоянно, а не 75 лет (Перечень
#: № 279-НҚ, п. 462 пп. 3: дела лиц, имеющих государственные награды,
#: почётные звания, учёные степени). Используется на этапе 5 (архив).
PERMANENT_STORAGE_AWARDS = frozenset({
    AwardKind.STATE_AWARD.value, AwardKind.HONORARY_TITLE.value, AwardKind.ACADEMIC_DEGREE.value,
})


class Award(HrBase):
    """Поощрение работника без денег: благодарность, грамота, ценный подарок,
    государственная награда, почётное звание, учёная степень.

    Не согласуется: поощрение объявляет приказ, который кадровик оформляет
    сам, а в системе остаётся запись о факте — для личного дела (пункт
    ``pf_award``), раздела «Поощрения и награды» личной карточки Т-2 и срока
    хранения дела (``PERMANENT_STORAGE_AWARDS``).
    """

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="awards")
    kind = models.CharField(max_length=24, choices=AwardKind.choices,
                            default=AwardKind.GRATITUDE, db_default=AwardKind.GRATITUDE.value)
    title = models.CharField(max_length=255, default="", db_default="", blank=True)
    awarded_at = models.DateField()
    basis = models.CharField(max_length=255, default="", db_default="", blank=True)
    note = models.TextField(default="", db_default="", blank=True)

    class Meta:
        verbose_name = "Поощрение"
        verbose_name_plural = "Поощрения"

    def __str__(self) -> str:
        return f"<Award(id={self.id}, employee_id={self.employee_id}, kind={self.kind!r})>"


# ── регистрация кадровых документов (учёт по запросу ФД, 20.11) ─────────────

class RegistrationJournal(models.TextChoices):
    """Журналы регистрации кадровых документов. Номер документа — порядковый
    в журнале с начала года плюс индекс журнала («12-к»); индексы и названия
    компания меняет в настройках (``registration_service.journal_settings``)."""

    PERSONNEL = "personnel", "Приказы по личному составу"
    LEAVE = "leave", "Отпуска"
    TRIP = "trip", "Командировки"
    INCENTIVE = "incentive", "Поощрения"
    DISCIPLINE = "discipline", "Взыскания"


class DocSequence(models.Model):
    """Счётчик номеров журнала за год — ``last`` последний выданный номер.

    Выдаёт номер атомарный upsert (``registration_service._next_seq``), как у
    ``bpp.NumberSequence``: уникальность ``(journal, year)`` сериализует
    одновременные регистрации без блокировок. ``base`` — последний номер,
    выданный на бумаге до запуска системы в этом году: номера до него не
    считаются пропусками журнала.
    """

    journal = models.CharField(max_length=16, choices=RegistrationJournal.choices)
    year = models.PositiveSmallIntegerField()
    last = models.PositiveIntegerField(default=0, db_default=0)
    base = models.PositiveIntegerField(default=0, db_default=0)

    class Meta:
        verbose_name = "Счётчик журнала регистрации"
        verbose_name_plural = "Счётчики журналов регистрации"
        constraints = [
            models.UniqueConstraint(fields=["journal", "year"], name="uq_hr_doc_sequence"),
        ]

    def __str__(self) -> str:
        return f"<DocSequence({self.journal}, {self.year}, last={self.last})>"


class DocRegistration(HrBase):
    """Запись журнала регистрации: какой документ под каким номером.

    Отдельный реестр, а не поля в каждой модели документа: журнал «Отпуска»
    общий у заявлений на отпуск и графика, «Поощрения» — у премий и
    поощрений, а уникальность номера в журнале держит одна таблица.
    Документ адресуется ключом типа (``hr_documents_service.SPECS``) и id —
    как и в ручках. Аннулированный номер остаётся в журнале и повторно не
    выдаётся (уникальность ``(journal, year, seq)`` — без условия).
    """

    journal = models.CharField(max_length=16, choices=RegistrationJournal.choices)
    year = models.PositiveSmallIntegerField()
    seq = models.PositiveIntegerField()
    #: Снимок «12-к»: смена индекса журнала старые номера не переписывает.
    number = models.CharField(max_length=32)
    reg_date = models.DateField()
    doc = models.CharField(max_length=32)
    object_id = models.PositiveIntegerField()
    employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL,
                                 related_name="doc_registrations")
    title = models.CharField(max_length=500, default="", db_default="", blank=True)
    registered_by = models.IntegerField(null=True, blank=True)
    manual = models.BooleanField(default=False, db_default=False)
    annulled_at = models.DateTimeField(null=True, blank=True)
    annulled_by = models.IntegerField(null=True, blank=True)
    annul_reason = models.CharField(max_length=500, default="", db_default="", blank=True)

    class Meta:
        verbose_name = "Регистрация кадрового документа"
        verbose_name_plural = "Журнал регистрации кадровых документов"
        constraints = [
            models.UniqueConstraint(fields=["journal", "year", "seq"],
                                    name="uq_hr_doc_registration_number"),
            models.UniqueConstraint(fields=["doc", "object_id"],
                                    condition=models.Q(annulled_at__isnull=True),
                                    name="uq_hr_doc_registration_live"),
        ]
        indexes = [models.Index(fields=["doc", "object_id"], name="ix_hr_doc_registration_doc")]

    def __str__(self) -> str:
        return f"<DocRegistration({self.number} от {self.reg_date}, {self.doc}#{self.object_id})>"


# ═══════════════════════════════════════════════════════════════════════════
#  Обучение с деньгами (учёт по запросу ФД, этап C; миграция 0046):
#  раздел 5 Т-2 «Повышение квалификации и обучение» переехал из JSON групп
#  анкеты (``EmployeeGroups.data["trainings"]``, перенос — 0047) в модель.
# ═══════════════════════════════════════════════════════════════════════════

class TrainingPayer(models.TextChoices):
    COMPANY = "company", "Компания"
    EMPLOYEE = "employee", "Работник"
    SHARED = "shared", "Компания и работник"


class TrainingPayment(models.TextChoices):
    NONE = "none", "Без оплаты"
    INVOICE = "invoice", "Счёт учебного центра"
    ACCOUNTABLE = "accountable", "Через подотчёт"
    REIMBURSEMENT = "reimbursement", "Возмещение работнику"


class TrainingRefundRule(models.TextChoices):
    PRO_RATA = "pro_rata", "Пропорционально недоработанному сроку"
    NONE = "none", "Не возмещается"


class Training(HrBase):
    """Повышение квалификации, переподготовка, обучение — раздел 5 Т-2.

    Сведения (курс, организация, даты, документ) видит и правит тот, кто ведёт
    анкету Т-2 (узел ``hr.employees.family``); деньги — стоимость, кто платит,
    способ оплаты, счёт в «Закупках и оплатах», сумма к возмещению — только
    держатель права «Зарплата и премия» (``hr.employees.salary``).

    Договор обучения — ст. 116 п. 6 и ст. 118 п. 4 ТК РК: письменное
    соглашение, в котором обязательны срок отработки и порядок возмещения
    затрат пропорционально недоработанному сроку. Случаи, когда работник не
    возмещает, определяет сам договор, поэтому система считает сумму, а
    удержание (ст. 115 п. 2 пп. 2, не больше 50 % зарплаты в месяц — п. 3)
    кадровик передаёт в «Начисления» сам.
    """

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="trainings")
    course = models.CharField(max_length=255)
    organization = models.CharField(max_length=255, default="", db_default="", blank=True)
    date_from = models.DateField(null=True, blank=True)
    date_to = models.DateField(null=True, blank=True)
    #: Сертификат, свидетельство: вид, серия, номер.
    document = models.CharField(max_length=255, default="", db_default="", blank=True)
    note = models.TextField(default="", db_default="", blank=True)

    # Деньги.
    cost = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    payer = models.CharField(max_length=16, choices=TrainingPayer.choices,
                             default=TrainingPayer.COMPANY,
                             db_default=TrainingPayer.COMPANY.value)
    #: Доля компании, %: «Компания» — 100, «Работник» — 0.
    company_share = models.DecimalField(max_digits=5, decimal_places=2, default=100,
                                        db_default=100)
    payment = models.CharField(max_length=16, choices=TrainingPayment.choices,
                               default=TrainingPayment.NONE,
                               db_default=TrainingPayment.NONE.value)
    # Счёт учебного центра в «Закупках и оплатах» (``СЧ-ГГГГ-NNNNNN``) и
    # последнее, что о нём узнали (``bpp.interface.find_by_number``).
    bpp_invoice_number = models.CharField(max_length=32, default="", db_default="", blank=True)
    invoice_status = models.CharField(max_length=32, default="", db_default="", blank=True)
    invoice_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    invoice_paid = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    invoice_checked_at = models.DateTimeField(null=True, blank=True)

    # Договор обучения и отработка.
    agreement_number = models.CharField(max_length=64, default="", db_default="", blank=True)
    agreement_date = models.DateField(null=True, blank=True)
    workoff_from = models.DateField(null=True, blank=True)
    workoff_to = models.DateField(null=True, blank=True)
    refund_rule = models.CharField(max_length=16, choices=TrainingRefundRule.choices,
                                   default=TrainingRefundRule.PRO_RATA,
                                   db_default=TrainingRefundRule.PRO_RATA.value)

    #: Метка строки анкеты, из которой запись перенесена (``0047``): повторный
    #: перенос её узнаёт и не дублирует.
    legacy_ref = models.CharField(max_length=64, default="", db_default="", blank=True)
    created_by = models.IntegerField(null=True, blank=True)

    class Meta:
        ordering = ("-date_from", "-id")
        verbose_name = "Обучение сотрудника"
        verbose_name_plural = "Обучение сотрудников"
        constraints = [
            models.CheckConstraint(
                condition=(models.Q(date_from__isnull=True) | models.Q(date_to__isnull=True)
                           | models.Q(date_from__lte=models.F("date_to"))),
                name="ck_hr_training_dates"),
            models.CheckConstraint(
                condition=(models.Q(workoff_from__isnull=True) | models.Q(workoff_to__isnull=True)
                           | models.Q(workoff_from__lte=models.F("workoff_to"))),
                name="ck_hr_training_workoff_dates"),
            models.CheckConstraint(condition=models.Q(cost__isnull=True) | models.Q(cost__gte=0),
                                   name="ck_hr_training_cost"),
            models.CheckConstraint(condition=models.Q(company_share__gte=0)
                                   & models.Q(company_share__lte=100),
                                   name="ck_hr_training_share"),
            models.UniqueConstraint(fields=["employee", "legacy_ref"],
                                    condition=~models.Q(legacy_ref=""),
                                    name="uq_hr_training_legacy_ref"),
        ]

    def __str__(self) -> str:
        return f"<Training({self.course}, employee={self.employee_id})>"
