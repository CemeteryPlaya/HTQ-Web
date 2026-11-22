"""Кто спрашивает: пользователь, компания, признаки узла ``payroll.items`` и
область видимости позиций.

Расчёт ролей гейта ``api_view(module=…)`` (``request.access_resolution``)
переиспользуется, если совпали компания и пользователь (приём
``apps/tender/services/tenders/ctx.py``). Область — та, с которой выдан модуль
``payroll``: «вся компания» видит все позиции, «отдел» — позиции сотрудников
своего поддерева (по отделу из снимка на день передачи).
"""

from __future__ import annotations

from dataclasses import dataclass

from apps.access import interface as access

NODE = "payroll.items"


@dataclass(frozen=True)
class Ctx:
    token: object
    company: str | None
    flags: frozenset[str]
    #: ``None`` — вся компания; список — отделы поддерева области.
    department_ids: tuple[int, ...] | None

    @classmethod
    def from_request(cls, request) -> "Ctx":
        company = (getattr(request, "company", None) or {}).get("slug")
        cached = getattr(request, "access_resolution", None)
        resolution = None
        if cached and cached[0] == company and cached[1] == request.token.user_id:
            resolution = cached[2]
        flags = access.flags_for(request.token, NODE, company, resolution=resolution)
        module = access.permissions_for(request.token, company,
                                        resolution=resolution).get("payroll") or {}
        scope = module.get("scope") or {}
        department_ids = None
        if scope.get("kind") == "department" and scope.get("id"):
            from apps.hr import interface as hr

            root = int(scope["id"])
            department_ids = tuple(hr.department_subtree_ids([root]).get(root) or (root,))
        return cls(request.token, company, frozenset(flags), department_ids)

    @property
    def user_id(self) -> int:
        return int(self.token.user_id)

    def can(self, flag: str) -> bool:
        return flag in self.flags
