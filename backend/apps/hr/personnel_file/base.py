"""Общее для модулей личного дела: отказ с текстом для человека и признак
увольнения.

Отдельным файлом, потому что на них опираются и ``service.py`` (чек-лист), и
``archive.py`` (закрытие и архив), а ``service.py`` сам зовёт ``archive.py`` —
без общего основания они импортировали бы друг друга по кругу.
``service.py`` реэкспортирует оба имени: вьюхи и тесты пишут
``pf_svc.PersonnelFileError``.
"""

from __future__ import annotations

from apps.hr.models import Employee, EmployeeStatus


class PersonnelFileError(Exception):
    """Отказ с готовым текстом для человека и HTTP-статусом."""

    def __init__(self, detail: str, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status = status


def is_dismissed(employee: Employee) -> bool:
    return (employee.status == EmployeeStatus.TERMINATED
            or employee.termination_date is not None)
