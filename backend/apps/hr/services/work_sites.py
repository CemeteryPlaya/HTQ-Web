"""Объекты, где работают сотрудники вне центрального офиса (24.11).

Человек часто работает не в ЦО, а на объекте проекта — в том числе за
границей (пример заказчика: Кыргызстан, Аккудук). Отдел и должность этого не
говорят, поэтому у сотрудника есть ``site_id`` — объект из справочника
объектов, который ведёт аппка tasks (``tasks.Site``). Кадрам нужны список для
формы сотрудника, подпись объекта в карточке и создание нового объекта прямо
из формы — всё через ``tasks.interface``.

Модуль «Задачи» у компании выключен — объектов нет: список пустой с
``available: false`` (форма прячет поле), подпись в карточке пустая. Это
штатная деградация, поэтому ``fallback(expected=True)``.
"""
from __future__ import annotations

from apps.core.services import ServiceDisabled
from apps.tasks import interface as tasks
from htqweb.fallback import fallback

SiteNameTaken = tasks.SiteNameTaken


def _tasks_off(site: str, exc: ServiceDisabled, value):
    return fallback(site, value, reason="модуль «Задачи» выключен — объектов нет",
                    expected=True, exc=exc)


def catalog() -> dict:
    """Все объекты (и закрытые: на них ещё могут числиться люди)."""
    try:
        return {"available": True, "items": tasks.list_sites_brief()}
    except ServiceDisabled as exc:
        return _tasks_off("hr.work_sites.catalog", exc, {"available": False, "items": []})


CLOSED = "closed"


def closed_detail(site: dict) -> str:
    """Отказ при выборе закрытого объекта (26.11): новые люди, командировки и
    приказы на закрытый объект не оформляются; то, что уже стоит у записи,
    остаётся — правка других полей объект не трогает."""
    return (f"Объект «{site['name']}» закрыт — выберите действующий объект или верните "
            f"ему статус «Работы идут» в разделе «Объекты».")


def brief(site_id: int | None) -> dict | None:
    """Подпись объекта сотрудника; ``None`` — не указан или не прочитать."""
    if site_id is None:
        return None
    try:
        rows = tasks.list_sites_brief([site_id])
    except ServiceDisabled as exc:
        return _tasks_off("hr.work_sites.brief", exc, None)
    return rows[0] if rows else None


def create(*, name: str, region: str | None = None, address: str | None = None) -> dict:
    """Новый объект; занятое название — ``SiteNameTaken`` с существующим."""
    return tasks.create_site(name=name, region=region, address=address)
