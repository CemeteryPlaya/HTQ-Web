"""Поиск людей для окна карточки (участники, этап S2).

Только действующие учётки — участники ТЕКУЩЕЙ компании: исполнителем задачи
компании не может стать человек, у которого нет в неё входа и который её
задачу даже не увидит. Поиск — по имени, логину и почте (``users``); состав
компании — ``companies.interface.active_member_ids``.
"""

from __future__ import annotations

from apps.companies import interface as companies
from apps.core.services import ServiceDisabled
from apps.hr import interface as hr
from apps.users import interface as users
from htqweb.fallback import fallback
from htqweb.tenancy.context import current_company_or_none

#: Сколько совпадений по всей платформе просматривать до отбора по компании:
#: поиск идёт от двух букв, совпадений единицы-десятки.
SCAN_LIMIT = 200


def search(query: str, limit: int) -> list[dict]:
    query = (query or "").strip()
    if len(query) < 2:
        return []
    rows = users.list_users_brief(search=query, limit=SCAN_LIMIT)
    return [_out(row) for row in _members(rows)[:limit]]


def by_ids(ids: list[int]) -> list[dict]:
    """Уже выбранные люди — имена в сохранённой автоматизации (конструктор
    S5) и карточка человека при наведении на аватар (волна 1 доработок,
    п.10). Ушедшего из компании или выключенного в ответе нет: ссылка на него
    ломает автоматизацию (спецификация логики §10).

    К полям поиска добавлены ``avatar_url``, ``position`` и ``department``.
    Кадры спрашиваются только в контексте компании: вне её кадровых карточек
    нет (а таблицы ``hr`` после ``tenancy_bootstrap`` — только в схемах
    компаний). Выключенные кадры — должность и отдел ``None``, ответ 200.
    """
    rows = _members(sorted(users.get_users_brief(set(ids)),
                           key=lambda row: row["full_name"] or ""))
    member_ids = [row["id"] for row in rows]
    # Без подмены: выключенный users уже ответил 503 на get_users_brief.
    avatars = users.avatar_urls(member_ids) if member_ids else {}
    cards = _hr_cards(member_ids) if member_ids and current_company_or_none() else {}
    out = []
    for row in rows:
        card = cards.get(row["id"]) or {}
        out.append({**_out(row),
                    "avatar_url": avatars.get(row["id"]),
                    "position": card.get("position_title"),
                    "department": card.get("department_name")})
    return out


def _hr_cards(user_ids: list[int]) -> dict[int, dict]:
    try:
        return hr.people_cards(user_ids)
    except ServiceDisabled as exc:
        return fallback("tasks.people.hr_cards_unavailable", {},
                        reason="кадры выключены — без должности и отдела",
                        expected=True, exc=exc)


def _members(rows: list[dict]) -> list[dict]:
    rows = [row for row in rows if row.get("is_active", True)]
    slug = current_company_or_none()
    if slug:
        members = set(companies.active_member_ids(slug))
        rows = [row for row in rows if row["id"] in members]
    return rows


def _out(row: dict) -> dict:
    return {"id": row["id"],
            "full_name": row.get("full_name") or row.get("username") or "",
            "email": row.get("email") or "",
            "username": row.get("username") or ""}
