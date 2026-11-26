"""Роуты домена hr под ``/api/hr/v1/`` (монтируется автодискавери по
``HrConfig.API_PREFIX``, см. htqweb/urls.py).

``APPEND_SLASH=False`` — Django сам не редиректит на вариант со слешем, а
307-редирект терял бы заголовок Authorization. Поэтому каждое написание пути
регистрируется явно, ровно как в apps/cms/urls.py.

Реальные вызовы фронта (frontend/src/api/hr.ts, frontend/src/pages/hr/*):
``departments/`` (list, create) и ``departments/{id}/`` (update, delete) —
все СО слешем; ``positions/``, ``positions/{id}/``, ``positions/levels/``,
``positions/permissions-catalog/`` — тоже со слешем; ``positions/{id}/weight``,
``positions/{id}/move``, ``positions/rebalance`` — БЕЗ слеша (ровно как в
роутере исходника). Варианты без явного использования во фронте
регистрируются защитно, по конвенции остальных аппок.

Рекрутинг (22.11, ``apps/hr/recruitment``, фронт — ``frontend/src/api/
recruitment.ts``): ``vacancies/`` — только список (вакансия рождается из
задачи «Подбор сотрудника», POST — 405), ``vacancies/{id}/`` (GET, PATCH,
DELETE = отменить), действия ``vacancies/{id}/{hold|resume|cancel|close|
reopen|claim}``; ``applications/`` (список, анкета), ``applications/{id}/``,
``applications/{id}/stage`` и ``/employee``; ``recruitment/settings``.

Порядок positions/* важен буквально: литеральные сегменты (``levels/``,
``permissions-catalog/``, ``rebalance``) объявлены ДО ``positions/<int:id>/``
— хотя конвертер ``int`` и так не матчит слова, порядок сохраняем для
ясности и на случай будущей смены конвертера (ровно как в роутере исходника:
"literal-segment routes MUST precede /{id}/").
"""
from django.urls import path

from . import views

urlpatterns = [
    path("departments/", views.departments_collection),
    path("departments", views.departments_collection),

    path("departments/tree", views.department_tree),
    path("departments/tree/", views.department_tree),

    path("departments/<int:department_id>/children", views.department_children),
    path("departments/<int:department_id>/children/", views.department_children),

    path("departments/<int:department_id>/employees", views.department_employees),
    path("departments/<int:department_id>/employees/", views.department_employees),

    path("departments/<int:department_id>/", views.department_detail),
    path("departments/<int:department_id>", views.department_detail),

    # ── positions ─────────────────────────────────────────────────────────
    path("positions/", views.positions_collection),
    path("positions", views.positions_collection),

    path("positions/levels/", views.level_thresholds_collection),
    path("positions/levels", views.level_thresholds_collection),

    path("positions/levels/<int:level_number>/next-weight", views.next_weight_for_level),
    path("positions/levels/<int:level_number>/next-weight/", views.next_weight_for_level),

    path("positions/levels/<int:level_number>", views.level_threshold_detail),
    path("positions/levels/<int:level_number>/", views.level_threshold_detail),

    path("positions/permissions-catalog/", views.get_permissions_catalog),
    path("positions/permissions-catalog", views.get_permissions_catalog),

    path("positions/rebalance", views.rebalance_positions),
    path("positions/rebalance/", views.rebalance_positions),

    path("positions/<int:id>/weight", views.update_position_weight),
    path("positions/<int:id>/weight/", views.update_position_weight),

    path("positions/<int:id>/move", views.move_position),
    path("positions/<int:id>/move/", views.move_position),

    path("positions/<int:id>/", views.position_detail),
    path("positions/<int:id>", views.position_detail),

    # Матрица замещения (блок E). Обе формы пути — APPEND_SLASH=False.
    path("positions/<int:id>/substitutions", views.position_substitutions),
    path("positions/<int:id>/substitutions/", views.position_substitutions),
    path("substitutions/<int:sub_id>", views.substitution_detail),
    path("substitutions/<int:sub_id>/", views.substitution_detail),
    path("acting-assignments", views.acting_collection),
    path("acting-assignments/", views.acting_collection),
    path("acting-assignments/<int:assignment_id>", views.acting_detail),
    path("acting-assignments/<int:assignment_id>/", views.acting_detail),

    # ── employees ─────────────────────────────────────────────────────────
    # Литеральный роут (me/) — ДО /<int:id>/, ровно как в роутере исходника
    # (users/ тоже был бы здесь, но эндпойнт отложен — см.
    # tests/test_employees_api.py растяжку). ``hr-level/`` снята задачей 9
    # блока I — свой уровень вызывающий узнаёт из ``/api/access/v1/me``.

    path("employees/me/", views.my_employee),
    path("employees/me", views.my_employee),

    path("employees/me/pmos", views.my_pmos),
    path("employees/me/pmos/", views.my_pmos),

    path("employees/me/card", views.my_employee_card),
    path("employees/me/card/", views.my_employee_card),

    # ── сверка идентичности Сотрудник <-> Аккаунт ────────────────────────
    # Литеральный identity-approver — ДО <int:id>, иначе резолвер увёл бы его
    # в detail-роут (APPEND_SLASH=False, поэтому оба написания).
    path("identity-approver/", views.identity_approver),
    path("identity-approver", views.identity_approver),

    path("identity-requests/<int:id>/decide/", views.identity_request_decide),
    path("identity-requests/<int:id>/decide", views.identity_request_decide),

    path("identity-requests/<int:id>/", views.identity_request_detail),
    path("identity-requests/<int:id>", views.identity_request_detail),

    path("identity-requests/", views.identity_requests_collection),
    path("identity-requests", views.identity_requests_collection),

    path("employees/users/<int:user_id>/prefill/", views.user_prefill),
    path("employees/users/<int:user_id>/prefill", views.user_prefill),

    path("employees/users/", views.employees_users_collection),
    path("employees/users", views.employees_users_collection),

    # ── префилл: перенос уже имеющихся данных в карточку ──────────────────
    # Литеральные роуты, поэтому здесь — ДО ``employees/<int:id>/`` (общее
    # правило этого файла). Каждый в двух написаниях: APPEND_SLASH = False.
    path("employees/sources/mailboxes/", views.employee_mailbox_sources),
    path("employees/sources/mailboxes", views.employee_mailbox_sources),

    path("employees/prefill/", views.employee_prefill_preview),
    path("employees/prefill", views.employee_prefill_preview),

    path("employees/match-suggestions/", views.employee_match_suggestions),
    path("employees/match-suggestions", views.employee_match_suggestions),

    path("employees/import-candidates/", views.employee_import_candidates),
    path("employees/import-candidates", views.employee_import_candidates),

    path("employees/bulk-import/", views.employee_bulk_import),
    path("employees/bulk-import", views.employee_bulk_import),

    path("employees/", views.employees_collection),
    path("employees", views.employees_collection),

    path("employees/<int:id>/transfer", views.transfer_employee),
    path("employees/<int:id>/transfer/", views.transfer_employee),

    path("employees/<int:id>/prefill/apply", views.employee_prefill_apply),
    path("employees/<int:id>/prefill/apply/", views.employee_prefill_apply),

    path("employees/<int:id>/history", views.employee_history),
    path("employees/<int:id>/history/", views.employee_history),

    path("employees/<int:id>/documents", views.employee_documents),
    path("employees/<int:id>/documents/", views.employee_documents),

    path("employees/<int:id>/pmos", views.employee_pmos),
    path("employees/<int:id>/pmos/", views.employee_pmos),

    path("employees/<int:id>/card", views.employee_card),
    path("employees/<int:id>/card/", views.employee_card),

    # ── employee_card — порт services/hr/app/api/v1/employee_card.py (роутер
    # исходника отдельный от employees.py, но тоже под prefix "/employees") ─
    path("employees/<int:employee_id>/card/t2", views.card_t2_detail),
    path("employees/<int:employee_id>/card/t2/", views.card_t2_detail),

    path("employees/<int:employee_id>/card/groups", views.card_groups_detail),
    path("employees/<int:employee_id>/card/groups/", views.card_groups_detail),

    # ── обучение с деньгами (раздел 5 Т-2, учёт по запросу ФД, этап C) ─────
    path("employees/<int:employee_id>/trainings", views.employee_trainings),
    path("employees/<int:employee_id>/trainings/", views.employee_trainings),
    path("employees/<int:employee_id>/trainings/<int:training_id>",
         views.employee_training_detail),
    path("employees/<int:employee_id>/trainings/<int:training_id>/",
         views.employee_training_detail),
    path("employees/<int:employee_id>/trainings/<int:training_id>/refresh-invoice",
         views.employee_training_refresh_invoice),
    path("employees/<int:employee_id>/trainings/<int:training_id>/refresh-invoice/",
         views.employee_training_refresh_invoice),
    path("employees/<int:employee_id>/trainings/<int:training_id>/payroll",
         views.employee_training_payroll),
    path("employees/<int:employee_id>/trainings/<int:training_id>/payroll/",
         views.employee_training_payroll),

    # ── личное дело: чек-лист, реквизиты дела, строки описи. Файлы дела — на
    # панели /api/files/v1/hr.employee/<id>/files/ (apps/hr/file_owners.py).
    path("employees/<int:id>/personnel-file", views.personnel_file_detail),
    path("employees/<int:id>/personnel-file/", views.personnel_file_detail),
    path("employees/<int:id>/personnel-file/entries/<int:entry_id>",
         views.personnel_file_entry_detail),
    path("employees/<int:id>/personnel-file/entries/<int:entry_id>/",
         views.personnel_file_entry_detail),
    path("employees/<int:id>/personnel-file/t2.xlsx", views.personnel_file_t2_export),
    # Этап 5: закрытие и архив — действие приходит аргументом из адреса.
    *[path(f"employees/<int:id>/personnel-file/{action}{slash}",
           views.personnel_file_action, {"action": action})
      for action in ("close", "reopen", "extract", "archive", "unarchive")
      for slash in ("", "/")],
    # Бланки для архива: обложка, внутренняя опись, лист-заверитель.
    *[path(f"employees/<int:id>/personnel-file/{doc}.xlsx",
           views.personnel_file_export, {"doc": doc})
      for doc in ("cover", "inventory", "certification")],
    path("personnel-files/journal.xlsx", views.personnel_files_journal),
    path("personnel-files", views.personnel_files_registry),
    path("personnel-files/", views.personnel_files_registry),
    path("personnel-file/settings", views.personnel_file_settings),
    path("personnel-file/settings/", views.personnel_file_settings),
    # Воинский учёт — раздел Т-2, свой узел hr.employees.military.
    path("employees/<int:id>/military", views.military_detail),
    path("employees/<int:id>/military/", views.military_detail),
    # Трудовой договор и ЕСУТД (личное дело, этап 3).
    path("employees/<int:id>/contracts", views.employment_contracts_collection),
    path("employees/<int:id>/contracts/", views.employment_contracts_collection),
    path("employees/<int:id>/contracts/<int:contract_id>", views.employment_contract_detail),
    path("employees/<int:id>/contracts/<int:contract_id>/", views.employment_contract_detail),
    path("employees/<int:id>/contracts/<int:contract_id>/amendments",
         views.contract_amendments_collection),
    path("employees/<int:id>/contracts/<int:contract_id>/amendments/",
         views.contract_amendments_collection),
    path("employees/<int:id>/contracts/<int:contract_id>/amendments/<int:amendment_id>",
         views.contract_amendment_detail),
    path("employees/<int:id>/contracts/<int:contract_id>/amendments/<int:amendment_id>/",
         views.contract_amendment_detail),
    path("esutd", views.esutd_registry),
    path("esutd/", views.esutd_registry),
    # Объекты, где работают сотрудники: список и создание из формы (24.11).
    path("work-sites", views.work_sites),
    path("work-sites/", views.work_sites),
    # Модуль «Объекты» (25.11): объекты с численностью, карточка с людьми.
    path("sites", views.sites_collection),
    path("sites/", views.sites_collection),
    path("sites/project-options", views.site_project_options),
    path("sites/project-options/", views.site_project_options),
    path("sites/<int:id>", views.site_card),
    path("sites/<int:id>/", views.site_card),
    # Кадровые документы сотрудника одним ответом — раздел личного дела.
    path("employees/<int:id>/hr-documents", views.employee_hr_documents),
    path("employees/<int:id>/hr-documents/", views.employee_hr_documents),
    # Строки графика отпусков.
    path("vacation-schedules/<int:id>/lines", views.vacation_schedule_lines),
    path("vacation-schedules/<int:id>/lines/", views.vacation_schedule_lines),
    path("vacation-schedules/<int:id>/lines/<int:line_id>", views.vacation_schedule_line_detail),
    path("vacation-schedules/<int:id>/lines/<int:line_id>/",
         views.vacation_schedule_line_detail),

    # ── calendar (employee_calendar_router исходника, prefix "/employees") ──
    # Литеральные ``calendar-template``/``shift`` — независимые последние
    # сегменты, не конфликтуют с ``calendar``/``calendar/<str:day>`` (разная
    # длина пути). ``calendar/<str:day>`` — ДО ``calendar-template``/``shift``
    # не требуется (разные литералы), но объявлен после голого ``calendar``
    # для читаемости (главное — не после ``employees/<int:id>/``).
    path("employees/<int:employee_id>/calendar-template", views.employee_calendar_template),
    path("employees/<int:employee_id>/calendar-template/", views.employee_calendar_template),

    path("employees/<int:employee_id>/shift", views.employee_shift_detail),
    path("employees/<int:employee_id>/shift/", views.employee_shift_detail),

    path("employees/<int:employee_id>/calendar/<str:day>", views.employee_day_override_detail),
    path("employees/<int:employee_id>/calendar/<str:day>/", views.employee_day_override_detail),

    path("employees/<int:employee_id>/calendar", views.employee_calendar),
    path("employees/<int:employee_id>/calendar/", views.employee_calendar),

    path("employees/<int:id>/", views.employee_detail),
    path("employees/<int:id>", views.employee_detail),

    # ── org ───────────────────────────────────────────────────────────────
    # Литеральные сегменты (``tree``, ``subordination-matrix``, ``relations``,
    # ``settings/deletion-strategy``) — порядок роутера исходника; конфликтов
    # с ``<int:relation_id>`` нет (int-конвертер слова не матчит), но порядок
    # сохраняем для ясности, как и в departments/positions.
    path("org/tree", views.org_tree),
    path("org/tree/", views.org_tree),

    path("org/subordination-matrix", views.org_subordination_matrix),
    path("org/subordination-matrix/", views.org_subordination_matrix),

    path("org/relations", views.add_reporting_relation),
    path("org/relations/", views.add_reporting_relation),

    # ``superior`` — литерал, поэтому СТРОГО до <int:relation_id>: int-конвертер
    # слово не матчит, но порядок сохраняем как и везде в этом файле.
    path("org/relations/superior", views.org_relation_superior),
    path("org/relations/superior/", views.org_relation_superior),

    path("org/relations/<int:relation_id>", views.org_relation_detail),
    path("org/relations/<int:relation_id>/", views.org_relation_detail),

    # ── org/employee-relations, org/departments/{id}/manager — не порт,
    # ручная правка руководителей/подчинённых на уровне сотрудников. Тот же
    # порядок: литералы (``employee-relations``) до ``<int:...>``.
    path("org/employee-relations", views.org_employee_relations_collection),
    path("org/employee-relations/", views.org_employee_relations_collection),

    path("org/employee-relations/superior", views.org_employee_relation_superior),
    path("org/employee-relations/superior/", views.org_employee_relation_superior),

    path("org/employee-relations/<int:relation_id>", views.org_employee_relation_detail),
    path("org/employee-relations/<int:relation_id>/", views.org_employee_relation_detail),

    path("org/departments/<int:department_id>/manager", views.org_department_manager),
    path("org/departments/<int:department_id>/manager/", views.org_department_manager),

    path("org/settings/deletion-strategy", views.org_deletion_strategy),
    path("org/settings/deletion-strategy/", views.org_deletion_strategy),

    # ── рекрутинг (apps/hr/recruitment, 22.11) ────────────────────────────
    path("recruitment/settings", views.recruitment_settings),
    path("recruitment/settings/", views.recruitment_settings),

    path("vacancies/", views.vacancies_collection),
    path("vacancies", views.vacancies_collection),

    path("vacancies/<int:id>/applications", views.vacancy_applications),
    path("vacancies/<int:id>/applications/", views.vacancy_applications),

    # Действия — явными маршрутами на одну ручку: неизвестное действие —
    # 404 маршрутизатора, а не ветка в диспетчере.
    *[path(f"vacancies/<int:id>/{action}{slash}", views.vacancy_action, {"action": action})
      for action in ("hold", "resume", "cancel", "close", "reopen", "claim")
      for slash in ("", "/")],

    path("vacancies/<int:id>/", views.vacancy_detail),
    path("vacancies/<int:id>", views.vacancy_detail),

    # Литеральный ``archive/`` — ДО ``/<int:id>/`` (ровно как в роутере
    # исходника: комментарий там явно объясняет, что иначе FastAPI попытался
    # бы распарсить "archive" как int и отдал 422).
    path("applications/archive/", views.applications_archive),
    path("applications/archive", views.applications_archive),

    path("applications/", views.applications_collection),
    path("applications", views.applications_collection),

    path("applications/<int:id>/stage", views.application_stage),
    path("applications/<int:id>/stage/", views.application_stage),
    path("applications/<int:id>/employee", views.application_employee),
    path("applications/<int:id>/employee/", views.application_employee),

    path("applications/<int:id>/", views.application_detail),
    path("applications/<int:id>", views.application_detail),

    # ── time-tracking ─────────────────────────────────────────────────────
    # Литеральные ``entries/`` и ``reports/{daily,weekly,monthly}`` — порядок
    # роутера исходника (не критично для int-конвертера, но сохраняем для
    # ясности, как и везде в этой аппке).
    path("time-tracking/", views.time_tracking_root),
    path("time-tracking", views.time_tracking_root),

    path("time-tracking/entries/", views.time_entries_collection),
    path("time-tracking/entries", views.time_entries_collection),

    path("time-tracking/entries/<int:id>/", views.time_entry_detail),
    path("time-tracking/entries/<int:id>", views.time_entry_detail),

    path("time-tracking/reports/daily", views.time_daily_report),
    path("time-tracking/reports/daily/", views.time_daily_report),

    path("time-tracking/reports/weekly", views.time_weekly_report),
    path("time-tracking/reports/weekly/", views.time_weekly_report),

    path("time-tracking/reports/monthly", views.time_monthly_report),
    path("time-tracking/reports/monthly/", views.time_monthly_report),

    # ── staffing ──────────────────────────────────────────────────────────
    # Литеральные ``occupancy``/``summary`` — ДО ``<int:line_id>`` (порядок
    # роутера исходника).
    path("staffing/occupancy", views.staffing_occupancy),
    path("staffing/occupancy/", views.staffing_occupancy),

    path("staffing/summary", views.staffing_summary),
    path("staffing/summary/", views.staffing_summary),

    path("staffing/", views.staffing_lines_collection),
    path("staffing", views.staffing_lines_collection),

    path("staffing/<int:line_id>", views.staffing_line_detail),
    path("staffing/<int:line_id>/", views.staffing_line_detail),

    # ── personnel-history ────────────────────────────────────────────────
    path("personnel-history/", views.personnel_history_collection),
    path("personnel-history", views.personnel_history_collection),

    path("personnel-history/<int:id>/", views.personnel_history_detail),
    path("personnel-history/<int:id>", views.personnel_history_detail),

    # ── calendar ──────────────────────────────────────────────────────────
    # Порт services/hr/app/api/v1/calendar.py (router prefix "/calendar",
    # 14 эндпойнтов). Литеральные сегменты (``templates``, ``working-days``,
    # ``import``, ``shift-patterns``) объявлены ДО ``<str:day>`` — решение
    # брифа: путь-параметр ``day`` использует ПРОСТОЙ строковый конвертер
    # (Django не имеет встроенного date-конвертера), который матчит ЛЮБОЙ
    # непустой сегмент без слеша — включая слова "templates"/"import"/etc,
    # поэтому порядок объявления здесь КРИТИЧЕН (не просто ради ясности, как
    # в остальных блоках этого файла): будь ``<str:day>`` объявлен раньше,
    # он перехватил бы "templates"/"working-days"/"import"/"shift-patterns".
    path("calendar/templates/", views.calendar_templates_collection),
    path("calendar/templates", views.calendar_templates_collection),

    path("calendar/templates/<int:template_id>/default", views.calendar_template_set_default),
    path("calendar/templates/<int:template_id>/default/", views.calendar_template_set_default),

    path("calendar/templates/<int:template_id>/", views.calendar_template_detail),
    path("calendar/templates/<int:template_id>", views.calendar_template_detail),

    path("calendar/working-days", views.calendar_working_days),
    path("calendar/working-days/", views.calendar_working_days),

    path("calendar/import", views.calendar_import_year),
    path("calendar/import/", views.calendar_import_year),

    path("calendar/shift-patterns/", views.shift_patterns_collection),
    path("calendar/shift-patterns", views.shift_patterns_collection),

    path("calendar/shift-patterns/<int:pattern_id>/", views.shift_pattern_detail),
    path("calendar/shift-patterns/<int:pattern_id>", views.shift_pattern_detail),

    # GET /calendar/ (год целиком) — bare "" под prefix "/calendar" в исходнике.
    path("calendar/", views.calendar_year),
    path("calendar", views.calendar_year),

    # Generic <str:day> — ПОСЛЕДНИЙ (см. комментарий выше).
    path("calendar/<str:day>/", views.calendar_day_override_detail),
    path("calendar/<str:day>", views.calendar_day_override_detail),

    # ── documents ─────────────────────────────────────────────────────────
    # Порт services/hr/app/api/v1/documents.py (4 эндпойнта, hr_document).
    path("documents/", views.documents_collection),
    path("documents", views.documents_collection),
    # Режим реестра после переноса в личные дела (этап 5 личного дела).
    path("documents/state", views.documents_state),
    path("documents/state/", views.documents_state),

    path("documents/<int:id>/", views.document_detail),
    path("documents/<int:id>", views.document_detail),

    # ── mongo-documents: маршруты сняты ──────────────────────────────────
    # Пять эндпойнтов над ex-Mongo коллекцией (решение D6) удалены вместе с
    # вьюхами и схемами — см. комментарий в views.py. Модель
    # EmployeeDocumentBlob осталась (данные cutover'а + django-admin).

    # ── pmo ───────────────────────────────────────────────────────────────
    # Порт services/hr/app/api/v1/pmo.py (10 эндпойнтов). Литеральный
    # ``members``/``org-chart`` — ДО ``<int:id>/`` (порядок роутера
    # исходника, как и везде в этой аппке).
    path("pmo/", views.pmo_collection),
    path("pmo", views.pmo_collection),

    path("pmo/<int:id>/members", views.pmo_members_collection),
    path("pmo/<int:id>/members/", views.pmo_members_collection),

    path("pmo/<int:id>/members/<int:member_id>", views.pmo_member_detail),
    path("pmo/<int:id>/members/<int:member_id>/", views.pmo_member_detail),

    path("pmo/<int:id>/org-chart", views.pmo_org_chart),
    path("pmo/<int:id>/org-chart/", views.pmo_org_chart),

    path("pmo/<int:id>/", views.pmo_detail),
    path("pmo/<int:id>", views.pmo_detail),

    # ── share-links ───────────────────────────────────────────────────────
    # Порт services/hr/app/api/v1/share_links.py (4 эндпойнта). Литеральный
    # ``{id}/audit`` — ДО голого ``<uuid:link_id>`` detail-роута (порядок
    # роутера исходника, как и везде в этой аппке).
    path("share-links/", views.share_links_collection),
    path("share-links", views.share_links_collection),

    path("share-links/<uuid:link_id>/audit", views.share_link_audit),
    path("share-links/<uuid:link_id>/audit/", views.share_link_audit),

    path("share-links/<uuid:link_id>", views.share_link_detail),
    path("share-links/<uuid:link_id>/", views.share_link_detail),

    # ── public (БЕЗ JWT) — порт services/hr/app/api/public/{org,employee}.py ──
    # ``<str:token>`` — raw token (secrets.token_urlsafe), не uuid/int.
    path("public/org/<str:token>", views.public_org_view),
    path("public/org/<str:token>/", views.public_org_view),

    path("public/employee/<str:token>", views.public_employee_view),
    path("public/employee/<str:token>/", views.public_employee_view),

    # ── department-files — порт services/hr/app/api/v1/department_files.py
    # (7 эндпойнтов). Литеральный ``department-files/search/`` — ДО
    # ``department-files/<int:file_id>/`` (порядок роутера исходника).
    path("department-folders/", views.department_folders_list),
    path("department-folders", views.department_folders_list),

    path("department-file-folders/", views.department_file_folders_collection),
    path("department-file-folders", views.department_file_folders_collection),

    path("department-files/search/", views.department_files_search),
    path("department-files/search", views.department_files_search),

    path("department-files/", views.department_files_collection),
    path("department-files", views.department_files_collection),

    path("department-files/<int:file_id>/", views.department_file_detail),
    path("department-files/<int:file_id>", views.department_file_detail),

    # ── audit (логи) — порт services/hr/app/api/v1/audit.py. Роутер
    # исходника смонтирован под prefix="/logs" (комментарий исходника:
    # "Mounted at `/logs` to match the frontend (HRLogs.tsx)").
    path("logs/", views.audit_logs),
    path("logs", views.audit_logs),

    # ── internal/supervisor (S2S, БЕЗ JWT) — снесён P1.3 (2026-07-22 audit
    # spec): S2S-эндпойнт вызывался другим FastAPI-сервисом (requests);
    # теперь все домены — один процесс, потребитель (apps.approvals)
    # резолвит руководителя через apps.hr.interface напрямую
    # (assignee_resolver._supervisor_of), без HTTP. Живых потребителей у
    # роута не было (grep по backend+frontend перед сносом — пусто).

    # Отправка кадрового предмета на согласование (блок G). Тип предмета в
    # пути, а не в теле: он часть адреса ресурса, и по нему же роутится
    # реестр signoff.
    path("approvals/<str:subject_type>/<int:subject_id>/submit", views.submit_subject),
    path("approvals/<str:subject_type>/<int:subject_id>/submit/", views.submit_subject),

    # ── holding — сводка по группе (блок H) ──────────────────────────────────
    path("holding/headcount", views.holding_headcount),
    path("holding/headcount/", views.holding_headcount),
]

# ── кадровые документы (личное дело, этап 4) ─────────────────────────────────
# Одни ручки на семь типов; тип уходит во вьюху аргументом ``doc``
# (``services/hr_documents_service.SPECS``).
for _doc in ("orders", "bonuses", "awards", "reprimands", "leave-requests",
             "business-trips", "vacation-schedules"):
    urlpatterns += [
        path(_doc, views.hr_docs_collection, {"doc": _doc}),
        path(f"{_doc}/", views.hr_docs_collection, {"doc": _doc}),
        # Учёт (запрос ФД): выгрузка реестра по отбору, регистрация номера.
        path(f"{_doc}/export.xlsx", views.hr_docs_export, {"doc": _doc}),
        path(f"{_doc}/<int:id>", views.hr_doc_detail, {"doc": _doc}),
        path(f"{_doc}/<int:id>/", views.hr_doc_detail, {"doc": _doc}),
        path(f"{_doc}/<int:id>/register", views.hr_doc_register, {"doc": _doc}),
        path(f"{_doc}/<int:id>/register/", views.hr_doc_register, {"doc": _doc}),
        path(f"{_doc}/<int:id>/register/annul", views.hr_doc_annul, {"doc": _doc}),
        path(f"{_doc}/<int:id>/register/annul/", views.hr_doc_annul, {"doc": _doc}),
        # Передача в бухгалтерию («Начисления», этап B): POST — передать, DELETE — отозвать.
        path(f"{_doc}/<int:id>/payroll", views.hr_doc_payroll, {"doc": _doc}),
        path(f"{_doc}/<int:id>/payroll/", views.hr_doc_payroll, {"doc": _doc}),
        # Печатная форма и ознакомление работников (24.11, пункт 2).
        path(f"{_doc}/<int:id>/print.pdf", views.hr_doc_print, {"doc": _doc}),
        path(f"{_doc}/<int:id>/acknowledgements", views.hr_doc_acks, {"doc": _doc}),
        path(f"{_doc}/<int:id>/acknowledgements/", views.hr_doc_acks, {"doc": _doc}),
        path(f"{_doc}/<int:id>/acknowledgements/remind", views.hr_doc_ack_remind,
             {"doc": _doc}),
        path(f"{_doc}/<int:id>/acknowledgements/remind/", views.hr_doc_ack_remind,
             {"doc": _doc}),
        path(f"{_doc}/<int:id>/acknowledgements/<int:employee_id>", views.hr_doc_ack_remove,
             {"doc": _doc}),
        path(f"{_doc}/<int:id>/acknowledgements/<int:employee_id>/", views.hr_doc_ack_remove,
             {"doc": _doc}),
    ]

# Временный исполнитель на время отсутствия (26.11) — только отпуск и командировка.
for _doc in ("leave-requests", "business-trips"):
    urlpatterns += [
        path(f"{_doc}/<int:id>/acting", views.hr_doc_acting, {"doc": _doc}),
        path(f"{_doc}/<int:id>/acting/", views.hr_doc_acting, {"doc": _doc}),
    ]

# Кадровые документы работника в профиле: ознакомление (24.11, самообслуживание).
urlpatterns += [
    path("me/hr-documents", views.my_hr_documents),
    path("me/hr-documents/", views.my_hr_documents),
    path("me/hr-documents/<str:doc>/<int:id>/acknowledge", views.my_hr_document_acknowledge),
    path("me/hr-documents/<str:doc>/<int:id>/acknowledge/", views.my_hr_document_acknowledge),
    path("me/hr-documents/<str:doc>/<int:id>/print.pdf", views.my_hr_document_print),
]

# «Применить к карточке» — только у приказов о переводе и увольнении (24.11).
urlpatterns += [
    path("orders/<int:id>/apply", views.hr_order_apply),
    path("orders/<int:id>/apply/", views.hr_order_apply),
    # Приказ о приёме кандидата → карточка, заведённая после него (25.11).
    path("orders/<int:id>/link-employee", views.hr_order_link_employee),
    path("orders/<int:id>/link-employee/", views.hr_order_link_employee),
]

# Журналы регистрации кадровых документов и их настройки (индексы).
urlpatterns += [
    path("registration-journal", views.registration_journal),
    path("registration-journal/", views.registration_journal),
    path("registration-journal.xlsx", views.registration_journal_xlsx),
    path("hr-documents/settings", views.hr_docs_settings),
    path("hr-documents/settings/", views.hr_docs_settings),
]
