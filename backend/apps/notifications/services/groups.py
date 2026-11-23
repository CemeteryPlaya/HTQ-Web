"""Группы событий уведомлений: по ним пользователь выбирает, что слать в Telegram."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Group:
    key: str
    label: str
    icon: str


GROUPS: tuple[Group, ...] = (
    Group("tasks", "Задачи и доски", "📋"),
    Group("calendar", "Календарь", "📅"),
    Group("signoff", "Согласования", "✅"),
    Group("bpp", "Закупки и оплаты", "💳"),
    Group("tender", "Тендеры", "📦"),
    Group("hr", "Кадры", "👤"),
    Group("conference", "Конференции", "🎥"),
    Group("digest", "Утренняя сводка", "☀️"),
    Group("other", "Прочее", "🔔"),
)
KEYS: frozenset[str] = frozenset(g.key for g in GROUPS)
_BY_KEY = {g.key: g for g in GROUPS}

_BY_TARGET = {
    "calendar_event": "calendar",
    "hr_identity_request": "hr",
    "employee": "hr",
    "conference_session": "conference",
}
# Порядок важен: более длинный префикс раньше короткого.
_BY_PREFIX = (
    ("tasks.calendar", "calendar"),
    ("tasks.", "tasks"),
    ("signoff.", "signoff"),
    ("bpp.", "bpp"),
    ("tender.", "tender"),
    ("hr.", "hr"),
    ("conference.", "conference"),
    ("digest.", "digest"),
)


def group_of(event: str, target_type: str = "") -> str:
    """Группа уведомления: сначала по типу объекта, затем по префиксу события."""
    if target_type in _BY_TARGET:
        return _BY_TARGET[target_type]
    for prefix, key in _BY_PREFIX:
        if event.startswith(prefix):
            return key
    return "other"


def label_of(key: str) -> str:
    return _BY_KEY[key].label


def icon_of(key: str) -> str:
    return _BY_KEY[key].icon
