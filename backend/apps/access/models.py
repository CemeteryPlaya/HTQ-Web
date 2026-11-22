"""Модель доступа: глобальный каталог ролей и его привязки к компаниям.

Все таблицы аппки живут в схеме ``public`` — роль заводится один раз на всю
группу (спека стадии 2, §1.3), поэтому ``apps.access`` НЕ входит в
``settings.TENANT_APPS``.

Компания хранится СЛАГОМ, а не внешним ключом. Соблазн поставить настоящий ключ
велик (обе таблицы в одной схеме, ссылочная целостность получалась бы бесплатно),
но ``Company`` принадлежит ``apps.companies``, а межаппных ForeignKey у платформы
нет — тот же инвариант, по которому ``hr.Employee.user_id`` обычный ``int``.
Слаг, а не ``id``, потому что разрешение прав получает из контекста запроса
именно слаг (``htqweb.tenancy.context.current_company``): ссылка по ``id``
стоила бы лишнего обращения в реестр на каждой проверке прав.

⚠️ ``search_path`` эти таблицы НЕ изолирует — они в ``public``. Изоляция держится
обязательным фильтром по ``company_slug`` в сервисном слое, и это единственная
её опора: забытый фильтр отдаёт права соседней компании, не выглядя ошибкой.
Сторож — ``apps/access/tests/test_guards.py``.
"""

from django.core.exceptions import ValidationError
from django.db import models


def _clean_role_company(company_slug: str, role) -> None:
    """``Role.clean()``-общая проверка для django-admin (блок I.2, R2, I-2).

    Django-admin — шестой путь выдачи роли (штатный API, сиды и ``access_grant``
    уже несут проверку сервисного слоя), и правит строки НАПРЯМУЮ через
    ``ModelForm``, минуя ``apps.access.services.assignment`` целиком. Вызов
    заведён здесь, а не только во вьюхах/сервисе, чтобы его получил и админ:
    ``ModelForm.full_clean()`` зовёт ``instance.clean()`` перед сохранением.
    Импорт сервиса — ленивый: ``services.assignment`` импортирует модели этого
    же модуля, прямой импорт на уровне модуля дал бы цикл.
    """
    if role is None:
        return
    from apps.access.services.assignment import assert_role_belongs
    from apps.access.services.errors import RoleNotInCompany

    try:
        assert_role_belongs(company_slug, role)
    except RoleNotInCompany as exc:
        raise ValidationError(str(exc)) from exc


class Level(models.TextChoices):
    NONE = "none", "Нет доступа"
    READ = "read", "Чтение"
    WRITE = "write", "Запись"
    ADMIN = "admin", "Администрирование"


# Порядок сравнения уровней. Один источник истины на бэкенде; у фронта своя
# копия в src/api/access.ts — сравнение нужно и до сетевого запроса.
LEVEL_ORDER = {Level.NONE: 0, Level.READ: 1, Level.WRITE: 2, Level.ADMIN: 3}


class ScopeKind(models.TextChoices):
    COMPANY = "company", "Компания"
    DEPARTMENT = "department", "Отдел"
    SITE = "site", "Объект"


#: Области, которые роль ДОЛЖНОСТИ (``PositionRole.scope_kind``) вправе
#: нести сегодня — подмножество ``ScopeKind``, а не весь набор (раунд правок
#: 1 ревью задачи 1b). ``SITE`` исключён: резолвер (``apps.access.services.
#: resolve``) умеет вычислять по держателю только «свой отдел», а «свой
#: объект» — нет (кадровая карточка не несёт ``site_id``). Расширять список
#: — осознанное решение вместе с резолвером, а не побочный эффект того, что
#: ``ScopeKind`` — общий enum с ``RoleAssignment``, которому нужны все три.
POSITION_ROLE_SCOPE_KINDS = tuple(
    (kind, label) for kind, label in ScopeKind.choices if kind != ScopeKind.SITE
)


class Role(models.Model):
    """Набор прав, действующий во всех компаниях группы (правила 1 и 3).

    Ни веса, ни родителя у роли нет: иерархию несёт должность. Второе дерево
    на роли означало бы второй ответ на вопрос «кто кому подчинён».
    """

    code = models.SlugField(max_length=64, unique=True)
    title = models.CharField(max_length=255)
    # Служебные роли сидируются и не удаляются через API.
    is_system = models.BooleanField(default=False, db_default=False)
    #: Компания, которой принадлежит роль; пусто — роль общая для группы.
    #: Именные роли переноса (hr-custom-<slug>-<id>) несут название
    #: должности своей компании, и соседям его видеть незачем (блок I.2).
    company_slug = models.CharField(max_length=32, null=True, blank=True,
                                    default=None, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Роль"
        verbose_name_plural = "Роли"
        ordering = ["title"]

    def __str__(self) -> str:
        return self.title


class RolePermission(models.Model):
    """Глубина роли на один узел реестра функций (``apps.access.registry``).

    Узел — путь вида ``hr``, ``hr.employees`` или ``hr.employees.salary``.
    Отсутствие строки НЕ означает «нет доступа»: не заданный явно узел
    наследует глубину ближайшего предка, у которого она задана (§1.8 спеки).
    Пустой набор флагов, наоборот, означает именно запрет — им перекрывают
    унаследованное разрешение.

    Флаги независимы и хранятся четырьмя колонками, а не битовой маской:
    их видно в django-admin и в SQL глазами, а маску пришлось бы расшифровывать
    в голове каждый раз, когда права разбирают по живой базе.
    """

    role = models.ForeignKey(Role, on_delete=models.CASCADE, related_name="permissions")
    node = models.CharField(max_length=128)

    can_view = models.BooleanField(default=False, db_default=False)
    can_create = models.BooleanField(default=False, db_default=False)
    can_edit = models.BooleanField(default=False, db_default=False)
    can_delete = models.BooleanField(default=False, db_default=False)

    class Meta:
        verbose_name = "Глубина роли"
        verbose_name_plural = "Глубина ролей"
        constraints = [
            models.UniqueConstraint(fields=["role", "node"], name="uniq_role_node"),
        ]
        indexes = [models.Index(fields=["node"])]

    @property
    def flags(self) -> frozenset[str]:
        from apps.access import depth

        return frozenset(
            flag for flag, on in (
                (depth.VIEW, self.can_view),
                (depth.CREATE, self.can_create),
                (depth.EDIT, self.can_edit),
                (depth.DELETE, self.can_delete),
            ) if on
        )

    def set_flags(self, flags) -> None:
        from apps.access import depth

        self.can_view = depth.VIEW in flags
        self.can_create = depth.CREATE in flags
        self.can_edit = depth.EDIT in flags
        self.can_delete = depth.DELETE in flags

    def __str__(self) -> str:
        return f"{self.role_id}: {self.node} = {sorted(self.flags) or 'нет доступа'}"


class PositionRole(models.Model):
    """Роль, выданная должности компании — штатный путь выдачи прав (правило 2).

    ``scope_kind`` (задача 1b блока I) — область роли ДОЛЖНОСТИ, и она
    принципиально другая вещь, чем область личного назначения
    (``RoleAssignment.scope_kind``/``scope_id``). У назначения область
    ФИКСИРУЕТСЯ В МОМЕНТ ВЫДАЧИ: конкретный ``scope_id`` записывается в
    строку и держится, пока назначение не перевыдадут заново. У роли
    должности область, наоборот, ВЫЧИСЛЯЕТСЯ на каждый запрос — по
    ДЕРЖАТЕЛЮ, а не по самой должности: «свой отдел» — это отдел ТЕКУЩЕГО
    сотрудника на этой должности (``apps.hr.interface.get_employee_brief`` →
    ``department_id``), и при смене сотрудника область меняется вместе с ним,
    без единой правки этой таблицы. Именно поэтому здесь НЕТ поля
    ``scope_id`` — заведи его, и «свой отдел» превратился бы в «отдел N,
    записанный такого-то числа», то есть в точности в личное назначение,
    которое эта модель штатно и не является (см. докстринг ``RoleAssignment``
    о том, зачем оно вообще существует отдельно). Разбор строки
    ``scope_kind`` в реальную область — ``apps.access.services.resolve``
    (``_position_role_ids``/``_role_scopes``), единственное место, которое
    читает кадровую карточку держателя ради этого поля.

    ``COMPANY`` (по умолчанию) — область не сужается вовсе, как до этой
    задачи. ``DEPARTMENT`` — резолвер подставляет отдел держателя; без
    кадровой карточки (следовательно, без известного отдела) роль этой
    должности у пользователя просто не действует — молча выдать ``COMPANY``
    в этом случае было бы ровно тем расширением доступа, ради устранения
    которого поле и заведено.

    ⚠️ ``choices`` — ``POSITION_ROLE_SCOPE_KINDS`` НИЖЕ, а не полный
    ``ScopeKind.choices`` (раунд правок 1 ревью задачи 1b). ``SITE``
    намеренно исключён: резолвер сегодня не умеет вычислять «свой объект»
    держателя — кадровая карточка не несёт ``site_id`` (см. ``resolve.py::
    _position_role_ids``), — а полный ``ScopeKind`` без сужения ``choices``
    позволял бы выставить его через ``/django-admin/``: ``PositionRoleAdmin``
    не задаёт ``fields``/``fieldsets`` и рендерит форму по всем полям модели,
    а штатный API (``apps.access.services.assignment.set_position_roles``)
    тогда ``scope_kind`` вообще не принимал (с 22.11, H-12, принимает — но
    только ``POSITION_ROLE_SCOPE_KINDS``) — админка была ЕДИНСТВЕННЫМ живым
    путём выставить недоступное резолверу значение, и делала это молча
    (запрос просто терял роль без единой записи в логе). Если значение вне
    ``POSITION_ROLE_SCOPE_KINDS`` всё же окажется в таблице в обход
    ``choices`` (прямой SQL, будущее расширение ``ScopeKind`` без синхронного
    расширения этого списка) — резолвер об этом кричит через
    ``fallback(..., expected=False)``, а не молчит (``resolve.py``).
    """

    company_slug = models.CharField(max_length=32, db_index=True)
    # Мягкая ссылка в apps.hr: должность лежит в схеме компании, FK поперёк
    # схем невозможен. Тот же приём, что у apps.signoff в маршрутах
    # согласования. id должностей нумеруются в каждой схеме независимо,
    # поэтому company_slug — обязательная часть ключа, а не уточнение.
    position_id = models.IntegerField()
    role = models.ForeignKey(Role, on_delete=models.CASCADE, related_name="position_links")
    scope_kind = models.CharField(
        max_length=16, choices=POSITION_ROLE_SCOPE_KINDS,
        default=ScopeKind.COMPANY, db_default=ScopeKind.COMPANY.value,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "Роль должности"
        verbose_name_plural = "Роли должностей"
        constraints = [
            models.UniqueConstraint(
                fields=["company_slug", "position_id", "role"],
                name="uniq_position_role",
            ),
        ]
        indexes = [models.Index(fields=["company_slug", "position_id"])]

    def clean(self) -> None:
        super().clean()
        _clean_role_company(self.company_slug, self.role if self.role_id else None)

    def __str__(self) -> str:
        return f"{self.company_slug}/должность {self.position_id}: {self.role_id}"


class RoleAssignment(models.Model):
    """Личное назначение роли — исключение из штатного пути (спека §1.2).

    Закрывает то, чего должность закрыть не может: директор холдинга без
    кадровой карточки, исполняющий обязанности, временное расширение.
    """

    company_slug = models.CharField(max_length=32, db_index=True)
    user_id = models.IntegerField()
    role = models.ForeignKey(Role, on_delete=models.CASCADE, related_name="assignments")
    scope_kind = models.CharField(max_length=16, choices=ScopeKind.choices)
    scope_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "Личное назначение роли"
        verbose_name_plural = "Личные назначения ролей"
        constraints = [
            # Два ЧАСТИЧНЫХ индекса вместо одного составного: в Postgres NULL
            # не равен NULL, поэтому обычная уникальность по scope_id
            # пропустила бы сколько угодно копий назначения на всю компанию.
            models.UniqueConstraint(
                fields=["company_slug", "user_id", "role", "scope_kind"],
                condition=models.Q(scope_id__isnull=True),
                name="uniq_assignment_unscoped",
            ),
            models.UniqueConstraint(
                fields=["company_slug", "user_id", "role", "scope_kind", "scope_id"],
                condition=models.Q(scope_id__isnull=False),
                name="uniq_assignment_scoped",
            ),
            # Область «компания» не имеет идентификатора, остальные — обязаны.
            # Проверка в БД, а не только в схеме запроса: django-admin и ORM
            # мимо вьюхи — такие же входы.
            models.CheckConstraint(
                condition=(
                    models.Q(scope_kind=ScopeKind.COMPANY, scope_id__isnull=True)
                    | (~models.Q(scope_kind=ScopeKind.COMPANY)
                       & models.Q(scope_id__isnull=False))
                ),
                name="assignment_scope_id_matches_kind",
            ),
        ]
        indexes = [models.Index(fields=["company_slug", "user_id"])]

    def clean(self) -> None:
        super().clean()
        _clean_role_company(self.company_slug, self.role if self.role_id else None)

    def __str__(self) -> str:
        return f"{self.company_slug}/пользователь {self.user_id}: {self.role_id}"
