"""Маршрут «Обзора» раздела ``/api/tender/v1/overview`` (ревью 22.11, H-22).

``APPEND_SLASH = False``: путь — в обоих написаниях. Строки явные: сторож прав
(``apps/access/tests/test_gate.py``) читает ``path(…, views.<имя>)``.
"""

from django.urls import path

from . import views_overview as views

urlpatterns = [
    path("overview", views.overview),
    path("overview/", views.overview),
]
