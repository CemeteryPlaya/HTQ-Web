"""Django-админка домена hr — вся под ServiceGatedAdminMixin.

Гейт обязателен: при выключенном сервисе `hr` админские экраны домена должны
отдавать 503-native (решение Р5), а не показывать данные выключенного домена.
Мета-тест apps/core/tests/test_invariants.py (Test 2) проверяет это
рефлексивно — незарегистрированная или не-gated модель уронит сюиту.
"""

from django.contrib import admin

from htqweb.admin_gate import ServiceGatedAdminMixin

from .models import (
    ActingAssignment,
    Application,
    ApplicationEvent,
    AuditLog,
    CalendarDay,
    Department,
    DepartmentFile,
    DepartmentFileFolder,
    Document,
    Employee,
    EmployeeCard,
    EmployeeDayOverride,
    EmployeeDocumentBlob,
    EmployeeGroups,
    EmployeeReportingOverride,
    EmployeeShiftAssignment,
    EmployeeWeekTemplate,
    LevelThreshold,
    OrgSettings,
    PersonnelHistory,
    PMO,
    PMODepartment,
    PMOMember,
    PMOPosition,
    Position,
    ReportingRelation,
    ShareableLink,
    ShareLinkAudit,
    ShiftPattern,
    StaffingPosition,
    TimeEntry,
    Vacancy,
    WeekTemplate,
)


@admin.register(Department)
class DepartmentAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "name", "path", "unit_type", "manager", "is_active")
    list_filter = ("is_active", "unit_type")
    search_fields = ("name", "path")
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("manager",)


@admin.register(Position)
class PositionAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "title", "department", "weight", "level",
                    "is_system", "is_active")
    list_filter = ("is_active", "is_system", "level")
    search_fields = ("title",)
    readonly_fields = ("created_at", "updated_at")

    def save_model(self, request, obj, form, change):
        """Отбрасывает ``hr_level`` из ``permissions`` при сохранении.

        Фикс-раунд 1 задачи 10 блока I.2 (находка Info-3 ревью): API
        должностей с этой задачи hr_level не пишет вовсе, но django-admin
        правит ``permissions`` сырым JSON-виджетом ``ModelAdmin`` — в обход
        Pydantic-схемы целиком, единственный оставшийся путь записи. Именно
        это било бы по обоснованию задачи из брифа («иначе значение,
        выставленное уже ПОСЛЕ переноса, подхватил бы повторный
        access_backfill_positions»). Ключи ``permissions`` (список, ради
        ``contracts.*``) остаются редактируемыми как есть — ``readonly_fields``
        закрыл бы и их, а это единственный оставшийся путь записи contracts.*
        (см. докстринг ``apps/hr/schemas.py::PositionPermissions``).
        """
        if isinstance(obj.permissions, dict) and "hr_level" in obj.permissions:
            obj.permissions = {
                key: value for key, value in obj.permissions.items() if key != "hr_level"
            }
        super().save_model(request, obj, form, change)


@admin.register(Employee)
class EmployeeAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "last_name", "first_name", "email", "department",
                    "position", "status", "is_deleted")
    list_filter = ("status", "is_deleted", "department")
    search_fields = ("last_name", "first_name", "email")
    readonly_fields = ("created_at", "updated_at")


@admin.register(LevelThreshold)
class LevelThresholdAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("level_number", "weight_from", "weight_to", "label", "color")
    ordering = ("level_number",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(ReportingRelation)
class ReportingRelationAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "superior_position", "subordinate_position", "relation_type",
                    "effective_from", "effective_to")
    list_filter = ("relation_type",)
    autocomplete_fields = ("superior_position", "subordinate_position")
    readonly_fields = ("created_at", "updated_at")


@admin.register(ActingAssignment)
class ActingAssignmentAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    """Временные исполнители должностей (мастер-план БЗО, D-22)."""

    list_display = ("id", "position", "employee", "date_from", "date_to", "basis")
    list_filter = ("date_from",)
    autocomplete_fields = ("position", "employee")
    readonly_fields = ("assigned_by_id", "created_at", "updated_at")


@admin.register(EmployeeReportingOverride)
class EmployeeReportingOverrideAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "superior", "subordinate", "relation_type", "created_by")
    list_filter = ("relation_type",)
    autocomplete_fields = ("superior", "subordinate")
    readonly_fields = ("created_at", "updated_at")


@admin.register(OrgSettings)
class OrgSettingsAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("key", "value", "updated_at")
    search_fields = ("key",)
    readonly_fields = ("updated_at",)


@admin.register(AuditLog)
class AuditLogAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "entity_type", "entity_id", "action", "changed_by", "created_at")
    list_filter = ("entity_type", "action")
    search_fields = ("entity_type", "entity_id", "changed_by")
    readonly_fields = ("created_at", "updated_at")


@admin.register(Vacancy)
class VacancyAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "title", "department", "position", "headcount", "status",
                    "close_reason", "task_id", "opened_at", "closed_at")
    list_filter = ("status", "close_reason", "department")
    search_fields = ("title",)
    # Задача заявки и автор — связь с apps.tasks; меняются только через
    # рекрутинг, иначе вакансия и задача разойдутся.
    readonly_fields = ("created_at", "updated_at", "task_id", "requested_by")
    autocomplete_fields = ("department", "position", "assigned_recruiter")


class ApplicationEventInline(admin.TabularInline):
    model = ApplicationEvent
    extra = 0
    can_delete = False
    fields = ("created_at", "kind", "from_status", "to_status", "comment", "actor_id")
    readonly_fields = fields

    def has_add_permission(self, request, obj=None):
        return False


@admin.register(Application)
class ApplicationAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "candidate_name", "candidate_phone", "candidate_email", "vacancy",
                    "status", "applied_at")
    list_filter = ("status", "source")
    search_fields = ("candidate_name", "candidate_email", "candidate_phone")
    readonly_fields = ("created_at", "updated_at", "interview_task_id", "onboarding_task_id")
    autocomplete_fields = ("vacancy", "employee")
    inlines = (ApplicationEventInline,)


@admin.register(ApplicationEvent)
class ApplicationEventAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "application", "kind", "from_status", "to_status", "created_at")
    list_filter = ("kind",)
    readonly_fields = ("application", "kind", "from_status", "to_status", "comment",
                       "actor_id", "created_at")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(TimeEntry)
class TimeEntryAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee", "date", "start_time", "end_time", "break_minutes")
    list_filter = ("date",)
    search_fields = ("project", "task")
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("employee",)


@admin.register(StaffingPosition)
class StaffingPositionAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "position", "department", "grade", "headcount", "salary",
                    "approval_state")
    list_filter = ("department", "approval_state")
    readonly_fields = ("created_at", "updated_at", "approval_state")
    autocomplete_fields = ("position", "department")
    # ``approval_state`` показывается, но не правится — как у всех восьми
    # согласуемых моделей contracts (``apps/contracts/admin.py``): его
    # единственный писатель — ``apps.signoff.services.engine``, и он пишет
    # его в одной транзакции с состоянием процесса. Правка отсюда развела бы
    # их, и «согласовано» на строке перестало бы значить, что согласование
    # было.


@admin.register(PersonnelHistory)
class PersonnelHistoryAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee", "event_type", "event_date", "created_by")
    list_filter = ("event_type",)
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("employee", "from_department", "to_department", "from_position", "to_position")


@admin.register(WeekTemplate)
class WeekTemplateAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "name", "is_default")
    list_filter = ("is_default",)
    search_fields = ("name",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(CalendarDay)
class CalendarDayAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "day", "day_type", "norm_hours")
    list_filter = ("day_type",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(EmployeeWeekTemplate)
class EmployeeWeekTemplateAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee", "week_template")
    autocomplete_fields = ("employee", "week_template")
    readonly_fields = ("created_at", "updated_at")


@admin.register(ShiftPattern)
class ShiftPatternAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "name", "holidays_off")
    list_filter = ("holidays_off",)
    search_fields = ("name",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(EmployeeShiftAssignment)
class EmployeeShiftAssignmentAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee", "shift_pattern", "anchor_date")
    autocomplete_fields = ("employee", "shift_pattern")
    readonly_fields = ("created_at", "updated_at")


@admin.register(EmployeeDayOverride)
class EmployeeDayOverrideAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee", "day", "day_type", "norm_hours")
    list_filter = ("day_type",)
    autocomplete_fields = ("employee",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(Document)
class DocumentAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "title", "doc_type", "employee", "uploaded_by", "file_size")
    list_filter = ("doc_type",)
    search_fields = ("title",)
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("employee", "uploaded_by")


@admin.register(EmployeeDocumentBlob)
class EmployeeDocumentBlobAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee_id", "doc_type", "created_at")
    list_filter = ("doc_type",)
    readonly_fields = ("created_at",)


@admin.register(EmployeeGroups)
class EmployeeGroupsAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee_id")


@admin.register(EmployeeCard)
class EmployeeCardAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "employee", "salary", "bonus", "inn")
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("employee",)


@admin.register(PMO)
class PMOAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "name", "code", "status", "head_employee")
    list_filter = ("status",)
    search_fields = ("name", "code")
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("head_employee",)


@admin.register(PMOMember)
class PMOMemberAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "pmo", "employee", "membership_type", "allocation_percent",
                    "is_primary", "from_date", "to_date")
    list_filter = ("membership_type", "is_primary")
    autocomplete_fields = ("pmo", "employee")


@admin.register(ShareableLink)
class ShareableLinkAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "label", "link_type", "target_type", "created_by_user_id",
                    "is_active", "created_at")
    list_filter = ("link_type", "target_type", "is_active")
    search_fields = ("label",)
    readonly_fields = ("created_at",)
    # token_hash — секретный материал; никогда не показываем сырой token.
    exclude = ("token",)


@admin.register(ShareLinkAudit)
class ShareLinkAuditAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "link", "action", "ip", "occurred_at")
    list_filter = ("action",)
    readonly_fields = ("occurred_at",)
    autocomplete_fields = ("link",)


@admin.register(DepartmentFileFolder)
class DepartmentFileFolderAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "department", "name", "created_by_user_id", "created_at")
    search_fields = ("name",)
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("department",)


@admin.register(DepartmentFile)
class DepartmentFileAdmin(ServiceGatedAdminMixin, admin.ModelAdmin):
    list_display = ("id", "department", "file_folder", "name", "file_size",
                    "uploaded_by_user_id", "created_at")
    list_filter = ("department",)
    search_fields = ("name",)
    readonly_fields = ("created_at", "updated_at")
    autocomplete_fields = ("department", "file_folder")


# PMODepartment/PMOPosition are NOT registered here — Django hard-rejects it.
# ``AdminSite.register`` (django/contrib/admin/sites.py) raises
# ``ImproperlyConfigured`` unconditionally for any model whose
# ``_meta.is_composite_pk`` is True, BEFORE any ModelAdmin subclass or mixin
# gets a say — there is no override point, ServiceGatedAdminMixin or
# otherwise. Both models use ``models.CompositePrimaryKey("pmo", ...)``
# (see models.py docstring above PMODepartment). This does not weaken the
# gate meta-test (apps/core/tests/test_invariants.py, Test 2): it only
# requires that a domain app with ≥1 model has ≥1 registered gated admin —
# ``hr`` already has dozens, including PMO/PMOMember above — not that every
# model is individually registered.
