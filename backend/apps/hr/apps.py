from django.apps import AppConfig


class HrConfig(AppConfig):
    default_auto_field = "django.db.models.AutoField"
    name = "apps.hr"
    verbose_name = "Кадры"
    # URL-автодискавери (htqweb/urls.py, PLAN.md §4.1): аппка монтируется под
    # этим префиксом без ручной строки include(...). Имя сервиса в реестре —
    # "hr" (apps/core/models.KNOWN_SERVICES,
    # htqweb/middleware/service_gate.PREFIX_TO_SERVICE).
    API_PREFIX = "api/hr/v1/"

    def ready(self):
        """Объявить кадровые объекты согласуемыми (блок G) и подключить
        читателей холдинга.

        Явный вызов, а не автопоиск: тот же приём и та же причина, что в
        ``apps/contracts/apps.py``. Импорт локальный — ``ready()`` вызывается
        после загрузки моделей, и импорт верхнего уровня их бы не дождался.

        ``holding_models`` — отдельный файл, а не часть ``models.py``
        (см. его докстринг), поэтому Django никогда не импортирует его сам:
        без явного импорта здесь ``HoldingEmployee`` и соседи не попадают в
        реестр моделей аппки, и ``makemigrations`` тихо не видит их вовсе
        («No changes detected») — тот же класс отказа, ради которого весь
        этот механизм fallback'ов в проекте настолько нетерпим к тишине.
        """
        from django.apps import apps

        from . import approval_hooks, file_owners, holding_models  # noqa: F401

        approval_hooks.register()
        # Файлы личного дела — владелец ``hr.employee`` в apps.files, резюме
        # кандидатов — ``hr.application``.
        file_owners.register()
        # Рекрутинг от задачи: типы задач «Подбор сотрудника», «Собеседование»,
        # «Выход сотрудника» — предметы кадров (apps/hr/recruitment).
        from .recruitment import task_bridge

        task_bridge.register()
        # Раздел ежедневной сводки «Кадры: внести в ЕСУТД» — только там, где
        # центр уведомлений установлен (как у bpp и signoff).
        if apps.is_installed("apps.notifications"):
            from .personnel_file import digest

            digest.register()
