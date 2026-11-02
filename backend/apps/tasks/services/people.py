"""Поиск людей для окна карточки (участники, этап S2).

Только действующие учётки — участники ТЕКУЩЕЙ компании: исполнителем задачи
компании не может стать человек, у которого нет в неё входа и который её
задачу даже не увидит. Поиск — по имени, логину и почте (``users``); состав
компании — ``companies.interface.active_member_ids``.
"""

from __future__ import annotations

from apps.companies import interface as companies
from apps.users import interface as users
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
    """Имена уже выбранных людей — например, в сохранённой автоматизации
    (конструктор S5). Ушедшего из компании или выключенного в ответе нет:
    ссылка на него ломает автоматизацию (спецификация логики §10)."""
    rows = sorted(users.get_users_brief(set(ids)), key=lambda row: row["full_name"] or "")
    return [_out(row) for row in _members(rows)]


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
