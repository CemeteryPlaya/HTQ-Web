"""«Начисления» в django-admin — только чтение.

Позиции передают и отзывают кадры, отметки ставит бухгалтер — всё через
сервис (`services/items.py`): там проверка источника в кадрах, область и
журнал. Правка из админки обошла бы и то, и другое, а запись журнала,
дописанная руками, была бы подделкой с произвольным ``actor_id``.
"""

from django.contrib import admin

from htqweb.admin_gate import ServiceGatedAdminMixin

from .models import PayrollEvent, PayrollItem


class _ReadOnly:
    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class PayrollEventInline(_ReadOnly, admin.TabularInline):
    model = PayrollEvent
    extra = 0
    fields = ("at", "kind", "actor_id", "comment")
    readonly_fields = fields


@admin.register(PayrollItem)
class PayrollItemAdmin(_ReadOnly, ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("month", "employee_name", "title", "amount", "purpose", "accrued_at",
                    "withdrawn_at")
    list_filter = ("purpose", "direction", "month")
    search_fields = ("employee_name", "title", "reg_number")
    inlines = (PayrollEventInline,)


@admin.register(PayrollEvent)
class PayrollEventAdmin(_ReadOnly, ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("at", "item", "kind", "actor_id")
    list_filter = ("kind",)
