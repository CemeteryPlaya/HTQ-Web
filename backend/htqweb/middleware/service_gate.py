from django.http import JsonResponse

from apps.core.services import disabled_layer, disabled_payload
from htqweb.tenancy import bpp_delegation
from htqweb.tenancy.context import reset_company, set_company

# Префикс URL → имя сервиса в реестре. Единственное место маппинга.
PREFIX_TO_SERVICE = {
    "/api/users/": "users",
    "/api/hr/": "hr",
    "/api/tasks/": "tasks",
    "/api/requests/": "approvals",
    "/api/cms/": "cms",
    "/api/media/": "media",
    "/api/files/": "files",
    "/api/email/": "mail",
    "/api/messenger/": "messenger",
    "/api/contracts/": "contracts",
    "/api/signoff/": "signoff",
    "/api/access/": "access",
    "/api/project/": "project",
    "/api/refdata/": "refdata",
    "/api/notifications/": "notifications",
    # Подмодули БЗО — ВЫШЕ префикса модуля: гейт берёт первое совпадение, а
    # родителя подмодуль проверяет сам (apps.core.services.disabled_layer).
    "/api/bpp/v1/budgets": "bpp_budget",
    "/api/bpp/v1/requests": "bpp_requests",
    "/api/bpp/v1/plan": "bpp_requests",
    "/api/bpp/v1/agreements": "bpp_agreements",
    "/api/bpp/v1/invoices": "bpp_invoices",
    "/api/bpp/v1/bank": "bpp_bank",
    "/api/bpp/v1/alternatives": "bpp_alternatives",
    "/api/bpp/v1/kpi": "bpp_alternatives",
    "/api/bpp/v1/accountable": "bpp_accountable",
    "/api/bpp/": "bpp",
    "/api/tender/": "tender",
    "/api/payroll/": "payroll",
    "/ws/messenger/": "messenger",
    "/ws/sfu/": "conference",
}

# Django app_label -> service-registry name (the name apps.core.services.
# service_enabled()/ServiceStatus.app_label expect), for the handful of apps
# whose Django app_label doesn't match the registry's service name 1:1.
#
# Kept directly below PREFIX_TO_SERVICE on purpose: both maps describe the
# same service topology and must be updated together — a reader/editor of
# one has no excuse for missing the other. (htqweb.admin_gate imports this
# from here rather than defining its own copy, for the same reason.)
#
# Known divergences, per PREFIX_TO_SERVICE's prefix -> service mapping:
#   "/api/requests/" -> service "approvals"
#   "/api/email/"    -> service "mail"
#   "/api/media/"    -> service "media"
# Whatever exact app_label those not-yet-ported apps land on, register it
# here so ServiceGatedAdminMixin asks the registry about the right name.
# Anything absent from this map falls back to using the app_label itself as
# the service name — true today for apps.core/apps.users/apps.cms, whose
# app_labels (core/users/cms) already match their KNOWN_SERVICES entry.
APP_LABEL_TO_SERVICE = {
    "approvals": "approvals",
    "mail": "mail",
    "media_files": "media",
}


def prefix_matches(path: str, prefix: str) -> bool:
    """Путь под префиксом гейта.

    Префикс со слешем на конце — обычное «начинается с». Префикс без слеша
    (подмодули БЗО: голый путь коллекции ``/api/bpp/v1/budgets`` тоже
    гейтится, ``APPEND_SLASH = False``) совпадает только на границе сегмента:
    иначе ``/api/bpp/v1/bank`` захватил бы условного соседа ``/api/bpp/v1/bank-xyz``
    и погасил его чужим рубильником.
    """
    if prefix.endswith("/"):
        return path.startswith(prefix)
    return path == prefix or path.startswith(prefix + "/")


def service_name_for_app_label(app_label: str) -> str:
    return APP_LABEL_TO_SERVICE.get(app_label, app_label)


class ServiceGateMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        for prefix, name in PREFIX_TO_SERVICE.items():
            if prefix_matches(request.path, prefix):
                off = disabled_layer(name)
                if off is None and bpp_delegation.is_delegated(request):
                    # Запрос БЗО переведён в компанию данных (решение 19.10) —
                    # рубильник спрошен у неё; у компании адреса модуль тоже
                    # обязан быть включён, иначе выключенный раздел открывался
                    # бы через чужие данные.
                    token = set_company(request.address_company["slug"])
                    try:
                        off = disabled_layer(name)
                    finally:
                        reset_company(token)
                if off is not None:
                    return JsonResponse(disabled_payload(*off), status=503)
                break
        return self.get_response(request)
