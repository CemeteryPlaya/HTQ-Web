"""Маршруты «Начислений» под /api/payroll/v1/ (монтирует ``htqweb/urls.py``
по ``PayrollConfig.API_PREFIX``). ``APPEND_SLASH = False`` — оба написания."""

from django.urls import path

from . import views

urlpatterns = [
    path("items", views.items),
    path("items/", views.items),
    path("items.xlsx", views.items_xlsx),
    path("items/accrue", views.accrue),
    path("items/accrue/", views.accrue),
    path("items/<int:id>", views.item_detail),
    path("items/<int:id>/", views.item_detail),
    path("items/<int:id>/unaccrue", views.unaccrue),
    path("items/<int:id>/unaccrue/", views.unaccrue),
    path("items/<int:id>/settle", views.settle),
    path("items/<int:id>/settle/", views.settle),
]
