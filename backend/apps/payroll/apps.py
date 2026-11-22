from django.apps import AppConfig


class PayrollConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.payroll"
    verbose_name = "Начисления"
    # «Начисления» — передача кадровых документов с деньгами в бухгалтерию
    # (запрос финансового директора 20.11, docs/plans/2026-11-20-hr-docs-
    # accounting-plan.md, этап B). Отдельная аппка, а не узел ``hr``: любой
    # узел ``hr.*`` поднял бы бухгалтеру уровень модуля ``hr`` и открыл кадровые
    # ручки, которые стоят только под уровнем модуля. Тенантная
    # (settings.TENANT_APPS — с 0001_initial): позиции в схеме компании, на бою
    # их таблицы доводит migrate_companies. Рубильник — по компании.
    API_PREFIX = "api/payroll/v1/"
