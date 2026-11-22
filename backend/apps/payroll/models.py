"""«Начисления»: позиции, переданные кадрами в бухгалтерию, и их журнал.

Кадровик передаёт утверждённый документ с деньгами (премию, командировку,
позже — обучение) с месяцем начисления; бухгалтер отмечает «начислено» на
своём экране, по командировке — ещё и авансовый отчёт. Позиция несёт
СНИМКИ (сотрудник, заголовок, регистрационный номер, сумма на день передачи):
бухгалтеру не нужен доступ к кадровым таблицам, а сам документ, пока
позиция действует, кадры не меняют (сторожит ``hr``).

Ссылка на источник — ключи соседа голыми значениями (``source_app``,
``source_doc``, ``source_id``): FK между аппками запрещён. Отзыв — мягкий
(``withdrawn_at``): журнал остаётся, а переданный заново документ получает
новую позицию.
"""

from __future__ import annotations

from django.db import models
from django.db.models import Q
from django.utils import timezone


class Purpose(models.TextChoices):
    """За что позиция. Обучение — этап C плана."""

    BONUS = "bonus", "Премия"
    TRIP_ADVANCE = "trip_advance", "Командировка"
    TRAINING_REIMBURSEMENT = "training_reimbursement", "Обучение: возмещение работнику"
    TRAINING_REFUND = "training_refund", "Обучение: удержание при увольнении"


class Direction(models.TextChoices):
    ACCRUAL = "accrual", "Начисление"
    DEDUCTION = "deduction", "Удержание"


class PayrollItem(models.Model):
    source_app = models.CharField(max_length=32)
    source_doc = models.CharField(max_length=32)
    source_id = models.BigIntegerField()
    purpose = models.CharField(max_length=32, choices=Purpose.choices)
    direction = models.CharField(max_length=16, choices=Direction.choices,
                                 default=Direction.ACCRUAL)

    # Снимки на день передачи.
    employee_id = models.BigIntegerField(null=True, blank=True)  # hr.Employee.id
    employee_name = models.CharField(max_length=255, blank=True, default="")
    personnel_number = models.CharField(max_length=32, blank=True, default="")
    department_id = models.BigIntegerField(null=True, blank=True)  # hr.Department.id
    department_name = models.CharField(max_length=255, blank=True, default="")
    title = models.CharField(max_length=500)
    reg_number = models.CharField(max_length=128, blank=True, default="")
    source_url = models.CharField(max_length=255, blank=True, default="")
    #: ``NULL`` — сумму считает бухгалтерия (у командировки без плановой суммы).
    amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    #: Месяц начисления — первое число месяца.
    month = models.DateField()
    comment = models.TextField(blank=True, default="")

    handed_over_at = models.DateTimeField(default=timezone.now)
    handed_over_by = models.BigIntegerField(null=True, blank=True)
    accrued_at = models.DateTimeField(null=True, blank=True)
    accrued_by = models.BigIntegerField(null=True, blank=True)
    # Авансовый отчёт по командировке: фактически израсходовано и дата отчёта.
    actual_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    report_date = models.DateField(null=True, blank=True)
    withdrawn_at = models.DateTimeField(null=True, blank=True)
    withdrawn_by = models.BigIntegerField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            # Документ передаётся по одному поводу один раз, пока не отозван.
            models.UniqueConstraint(fields=["source_app", "source_doc", "source_id", "purpose"],
                                    condition=Q(withdrawn_at__isnull=True),
                                    name="uq_payroll_item_live_source"),
            models.CheckConstraint(condition=Q(amount__isnull=True) | Q(amount__gt=0),
                                   name="ck_payroll_item_amount"),
            models.CheckConstraint(condition=Q(actual_amount__isnull=True)
                                   | Q(actual_amount__gte=0),
                                   name="ck_payroll_item_actual_amount"),
            models.CheckConstraint(condition=Q(month__day=1), name="ck_payroll_item_month"),
            # Начисленную позицию не отзывают: сначала бухгалтер снимает отметку.
            models.CheckConstraint(condition=Q(accrued_at__isnull=True)
                                   | Q(withdrawn_at__isnull=True),
                                   name="ck_payroll_item_accrued_live"),
        ]
        indexes = [
            models.Index(fields=["month"], name="ix_payroll_item_month"),
            models.Index(fields=["source_app", "source_doc", "source_id"],
                         name="ix_payroll_item_source"),
        ]
        ordering = ("-month", "employee_name", "id")
        verbose_name = "Позиция начислений"
        verbose_name_plural = "Позиции начислений"

    def __str__(self) -> str:
        return f"{self.title} ({self.month:%m.%Y})"


class EventKind(models.TextChoices):
    HANDED_OVER = "handed_over", "Передано в бухгалтерию"
    WITHDRAWN = "withdrawn", "Отозвано кадрами"
    ACCRUED = "accrued", "Начислено"
    UNACCRUED = "unaccrued", "Отметка «начислено» снята"
    SETTLED = "settled", "Авансовый отчёт"


class PayrollEvent(models.Model):
    """Журнал позиции: кто, что и когда сделал. Только вставка — строки не
    правятся и не удаляются (позиции тоже не удаляются: отзыв мягкий)."""

    item = models.ForeignKey(PayrollItem, on_delete=models.PROTECT, related_name="events")
    kind = models.CharField(max_length=32, choices=EventKind.choices)
    actor_id = models.BigIntegerField(null=True, blank=True)
    at = models.DateTimeField(default=timezone.now)
    comment = models.TextField(blank=True, default="")
    data = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ("at", "id")
        verbose_name = "Событие начисления"
        verbose_name_plural = "События начислений"
