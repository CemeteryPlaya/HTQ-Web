"""Схемы контракта ``/api/access/v1`` — спека стадии 2, §4.

Контракт заморожен: менять эти классы можно только вслед за правкой документа,
иначе фронт и бэкенд разъедутся молча (риск 1 спеки).

``RootModel`` для тел-списков (§4.2, §4.4) — не украшение: ``api_view(body=)``
валидирует тело через ``model_validate_json``, а голый ``list`` моделью
pydantic не является.
"""

from __future__ import annotations

from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
    model_validator,
)

from apps.access.models import Level, ScopeKind


# ── Роль (§4.1) ───────────────────────────────────────────────────────────

class RoleRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    title: str
    is_system: bool
    #: Компания, которой принадлежит роль; ``None`` — роль общая для группы
    #: (блок I.2, R2).
    company_slug: str | None = None


class RoleIn(BaseModel):
    code: str = Field(min_length=1, max_length=64, pattern=r"^[-a-zA-Z0-9_]+$")
    title: str = Field(min_length=1, max_length=255)


class RolePatchIn(BaseModel):
    """Правка роли: название, код или оба. Пустое тело — не ошибка, а no-op."""

    title: str | None = Field(default=None, min_length=1, max_length=255)
    code: str | None = Field(default=None, min_length=1, max_length=64,
                             pattern=r"^[-a-zA-Z0-9_]+$")


# ── Глубина роли (§4.2) ───────────────────────────────────────────────────

class PermissionItem(BaseModel):
    """Глубина на одном узле реестра функций.

    Можно прислать либо ``preset`` (шесть названных уровней), либо ``flags``
    напрямую — своя комбинация тоже допустима. Прислать оба нельзя: тогда
    непонятно, что имелось в виду, а угадывать в правах нельзя.
    """

    node: str = Field(min_length=1, max_length=128)
    flags: list[str] | None = None
    preset: str | None = None

    @model_validator(mode="after")
    def one_of_two(self):
        if self.preset is None and self.flags is None:
            raise ValueError("нужен либо preset, либо flags")
        if self.preset is not None and self.flags is not None:
            raise ValueError("preset и flags вместе не принимаются")
        return self

    @field_validator("preset")
    @classmethod
    def preset_is_known(cls, value: str | None) -> str | None:
        from apps.access import depth

        if value is not None and value not in depth.PRESETS:
            raise ValueError(f"неизвестный уровень: {value}")
        return value

    @field_validator("flags")
    @classmethod
    def flags_are_known(cls, value: list[str] | None) -> list[str] | None:
        from apps.access import depth

        if value is None:
            return value
        bad = sorted(set(value) - set(depth.FLAGS))
        if bad:
            raise ValueError(f"неизвестные признаки глубины: {bad}")
        return value


PermissionsIn = RootModel[list[PermissionItem]]


# ── Роли должности (§4.3) ─────────────────────────────────────────────────

class PositionRoleRead(BaseModel):
    role_id: int
    code: str
    title: str
    #: Область роли должности: ``company`` | ``department`` (H-12).
    scope_kind: str


class PositionRoleItem(BaseModel):
    role_id: int
    #: Не передана — у уже выданной роли область не меняется, новая получает
    #: ``company``. ``site`` для роли должности недопустим
    #: (``models.POSITION_ROLE_SCOPE_KINDS``).
    scope_kind: Literal["company", "department"] | None = None


class PositionRolesIn(BaseModel):
    """Набор ролей должности — РОВНО одно из двух полей.

    ``roles`` (с областью на каждую роль) — форма диалога «Роли должности»
    с 22.11 (H-12). ``role_ids`` — прежняя форма: оставлена для старых
    клиентов; с ней область уже выданных ролей не меняется, а новые роли
    получают ``company``.
    """

    role_ids: list[int] | None = None
    roles: list[PositionRoleItem] | None = None

    @model_validator(mode="after")
    def exactly_one_form(self) -> "PositionRolesIn":
        if (self.role_ids is None) == (self.roles is None):
            raise ValueError("нужно ровно одно из полей: roles или role_ids")
        return self

    def role_id_list(self) -> list[int]:
        if self.roles is not None:
            return [item.role_id for item in self.roles]
        return list(self.role_ids or [])

    def scope_map(self) -> dict[int, str]:
        return {item.role_id: item.scope_kind for item in (self.roles or [])
                if item.scope_kind is not None}


# ── Личные назначения (§4.4) ──────────────────────────────────────────────

class AssignmentItem(BaseModel):
    role_id: int
    scope_kind: ScopeKind
    scope_id: int | None = None


AssignmentsIn = RootModel[list[AssignmentItem]]


# ── Права текущего пользователя (§4.5) ────────────────────────────────────

class MeScope(BaseModel):
    kind: ScopeKind
    id: int | None


class MeEntry(BaseModel):
    level: Level
    scope: MeScope


class MeRead(BaseModel):
    company: str | None
    permissions: dict[str, MeEntry]
    # Полная картина по узлам реестра: нужна интерфейсу, чтобы скрывать
    # отдельные поля и кнопки, а не только целые разделы. Уровни модулей выше —
    # проекция этой же карты, оставленная ради маршрутов и гейта.
    depth: dict[str, list[str]] = {}
    # Страницы, закрытые роли явным запретом. Список коротких путей маршрутов —
    # фронт сверяет его с route.path. Пусто у подавляющего большинства ролей:
    # страница — вето, а не разрешение.
    hidden_pages: list[str] = []
    subordinate_companies: list[str]
    # Слаги компаний, чья обслуживающая должность дала часть прав выше
    # (§4.5 расширен задачей 6 блока C, аддитивно). Список, а не одна строка:
    # предки не взаимоисключающи (решение заказчика 7) — роли всех
    # обслуживающих предков складываются, и один слаг лгал бы, когда их
    # больше одного. Отсортирован, пусто у суперпользователя (права ниоткуда
    # не наследуются) и у всех, кому наследование ничего не дало.
    inherited_from: list[str] = []
    # Компания запроса в архиве (спека архива §7.1): уровни выше уже
    # понижены до read, depth — только view. Фронту — баннер «только
    # чтение» без второго запроса.
    company_archived: bool = False
