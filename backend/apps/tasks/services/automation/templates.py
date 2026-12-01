"""Шаблоны автоматизации по ссылке (волна 4, п.12; спека §2.3).

Шаблон — личная копия правила доски: сохранить его вправе всякий, кто видит
доску (список автоматизаций видит он же), администратором быть не нужно.
Передаётся ссылкой: токен ``secrets.token_urlsafe(32)``, в базе только его
SHA-256, сырой отдаётся один раз в ответе выдачи; перевыпуск заменяет хеш,
отзыв стирает. Открыть ссылку может только вошедший участник той же
компании (схема компании — изоляция), любой отказ — один и тот же 404.

Применение к другой доске — черновик для конструктора (``draft``): шаги
разбираются текущим каталогом и вычищаются от чужих ссылок по одной таблице
``catalog.REF_PLACES``; в базу ничего не пишется, проверка ссылок — при
обычном сохранении автоматизации.

Лимит — ``TEMPLATE_LIMIT`` шаблонов на владельца, проверка и запись — под
``pg_advisory_xact_lock``, как ``rules._lock``. Журнал запусков шаблоны не
пишут: правило рождается только сохранением конструктора.
"""

from __future__ import annotations

import hashlib
import re
import secrets

from django.db import connection, transaction
from django.http import Http404
from django.utils import timezone

from htqweb.errors import DomainError

from ...models import AutomationRule, AutomationTemplate, BoardField, BoardSettings
from .. import board_fields
from .. import board_service
from .. import hydration
from . import catalog
from . import rules

TEMPLATE_LIMIT = 100
SHARE_PREFIX = "/tasks/automation/shared/"
NOT_FOUND = "Шаблон не найден"
RULE_NOT_FOUND = "Automation not found"
RULE_OUTDATED = "Автоматизация сохранена в прежнем виде — откройте её и сохраните заново"
BOARD_INVALID = "Доска: personal, department:<id> или project:<id>"
_BOARD_KEY = re.compile(r"(personal|(department|project):[1-9][0-9]{0,9})")


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _lock(owner_id: int) -> None:
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(hashtext(%s))",
                       [f"tasks.automation_templates:{owner_id}"])


def payload(template: AutomationTemplate) -> dict:
    """Шаблон для владельца — без хеша токена."""
    steps = template.payload if isinstance(template.payload, dict) else {}
    return {
        "id": template.pk,
        "name": template.name,
        "kind": template.kind,
        "icon": template.icon,
        "trigger": steps.get("trigger", {}),
        "conditions": steps.get("conditions", []),
        "actions": steps.get("actions", []),
        "ref_names": template.ref_names or {},
        "source_rule_id": template.source_rule_id,
        "shared": bool(template.share_token_hash),
        "shared_at": template.shared_at,
        "created_at": template.created_at,
        "updated_at": template.updated_at,
    }


def create_template(owner_id: int, *, name: str, kind: str, payload: dict, icon: str = "",
                    ref_names: dict | None = None,
                    source_rule_id: int | None = None) -> AutomationTemplate:
    """Новый шаблон владельца под лимитом. Транзакция — здесь же: замок
    ``pg_advisory_xact_lock`` держится до её конца."""
    with transaction.atomic():
        _lock(owner_id)
        if AutomationTemplate.objects.filter(owner_id=owner_id).count() >= TEMPLATE_LIMIT:
            raise DomainError("automation_template_limit",
                              f"Шаблонов автоматизации — не больше {TEMPLATE_LIMIT}", status=422)
        return AutomationTemplate.objects.create(
            owner_id=owner_id, name=name, kind=kind, icon=icon, payload=payload,
            ref_names=ref_names if ref_names is not None else {"fields": {}, "templates": {}},
            source_rule_id=source_rule_id)


def _ref_names(rule: AutomationRule, steps: tuple) -> dict:
    """Снимок имён полей (с вариантами) и шаблонов чек-листов доски правила —
    по ``_collect`` над РАЗОБРАННЫМИ моделями (не ``references``: тот на
    неразборчивом правиле молча отдал бы пустой снимок)."""
    refs = catalog._Refs(None)
    catalog._collect(refs, *steps)
    fields = {}
    if refs.fields:
        for field in BoardField.objects.filter(pk__in=list(refs.fields),
                                               board_kind=rule.board_kind,
                                               board_id=rule.board_id).order_by("pk"):
            fields[str(field.pk)] = {
                "name": field.name, "type": field.field_type,
                "options": [{"id": option["id"], "name": option["name"]}
                            for option in field.options or []]}
    names = {}
    if refs.templates:
        row = BoardSettings.objects.filter(board_kind=rule.board_kind,
                                           board_id=rule.board_id).first()
        names = {item["id"]: item["title"] for item in board_fields.templates_of(row)
                 if item["id"] in refs.templates}
    return {"fields": fields, "templates": names}


def from_rule(request, rule_id: int, name: str | None) -> dict:
    """Шаблон вызывающего из правила видимой ему доски. Несуществующее правило
    и правило невидимой доски — один и тот же 404: иначе по тексту можно было
    бы перебором отличать живые ``id`` правил чужих досок. ``ServiceDisabled``
    (выключенный ``hr`` у доски отдела) не ловится — остаётся 503."""
    rule = AutomationRule.objects.filter(pk=rule_id).first()
    if rule is None:
        raise Http404(RULE_NOT_FOUND)
    try:
        board_service.resolve(request, rule.board_kind, rule.board_id)
    except Http404:
        raise Http404(RULE_NOT_FOUND) from None
    steps = catalog.parse_steps(rule.kind, {"trigger": rule.trigger,
                                            "conditions": rule.conditions,
                                            "actions": rule.actions}, message=RULE_OUTDATED)
    title = (name or "").strip() or (rule.name or "").strip()
    if not title:
        raise DomainError("automation_invalid", "Назовите шаблон", status=422,
                          details={"path": "name"})
    template = create_template(
        request.token.user_id, name=title, kind=rule.kind, icon=rule.icon,
        payload={"trigger": rule.trigger, "conditions": rule.conditions, "actions": rule.actions},
        ref_names=_ref_names(rule, steps), source_rule_id=rule.pk)
    return payload(template)


def list_own(owner_id: int) -> list[dict]:
    return [payload(template) for template in
            AutomationTemplate.objects.filter(owner_id=owner_id).order_by("-created_at", "-id")]


def _own(owner_id: int, template_id: int) -> AutomationTemplate:
    template = AutomationTemplate.objects.filter(pk=template_id, owner_id=owner_id).first()
    if template is None:
        raise Http404(NOT_FOUND)
    return template


def delete_own(owner_id: int, template_id: int) -> None:
    _own(owner_id, template_id).delete()


def share(owner_id: int, template_id: int) -> dict:
    """Новая ссылка: хеш нового токена заменяет прежний — старая ссылка
    перестаёт открываться. Сырой токен — только в этом ответе."""
    template = _own(owner_id, template_id)
    token = secrets.token_urlsafe(32)
    template.share_token_hash = _hash(token)
    template.shared_at = timezone.now()
    template.save(update_fields=["share_token_hash", "shared_at", "updated_at"])
    return {"path": f"{SHARE_PREFIX}{token}"}


def unshare(owner_id: int, template_id: int) -> None:
    template = _own(owner_id, template_id)
    if template.share_token_hash is not None or template.shared_at is not None:
        template.share_token_hash = None
        template.shared_at = None
        template.save(update_fields=["share_token_hash", "shared_at", "updated_at"])


def _by_token(token: str) -> AutomationTemplate:
    template = AutomationTemplate.objects.filter(share_token_hash=_hash(token)).first()
    if template is None:
        raise Http404(NOT_FOUND)
    return template


def shared(request, token: str) -> dict:
    """Шаблон по ссылке — сырые шаги (``payload`` не разбирается: шаблон
    прежнего вида всё равно можно посмотреть и скопировать)."""
    template = _by_token(token)
    briefs = hydration.user_briefs([template.owner_id])
    steps = template.payload if isinstance(template.payload, dict) else {}
    return {
        "name": template.name,
        "kind": template.kind,
        "icon": template.icon,
        "trigger": steps.get("trigger", {}),
        "conditions": steps.get("conditions", []),
        "actions": steps.get("actions", []),
        "ref_names": template.ref_names or {},
        "owner_name": hydration.user_name(briefs, template.owner_id),
        "is_own": template.owner_id == request.token.user_id,
    }


def copy_shared(request, token: str) -> dict:
    """Копия по ссылке — новый шаблон вызывающего, без ссылки и без правила-
    источника. Оригинал не меняется."""
    source = _by_token(token)
    template = create_template(
        request.token.user_id, name=source.name, kind=source.kind, icon=source.icon,
        payload=source.payload, ref_names=source.ref_names, source_rule_id=None)
    return payload(template)


def draft(request, template_id: int, board_key: str | None) -> dict:
    """Черновик шаблона для доски — порядок проверок закреплён (спека §2.3
    п.2): шаблон свой → ключ доски → доска видна → не личная → вызывающий её
    администратор → шаги разбираются → вычистка. Ответ на чужой шаблон не
    зависит от ``board``."""
    template = _own(request.token.user_id, template_id)
    if not board_key or not _BOARD_KEY.fullmatch(board_key):
        raise DomainError("board_invalid", BOARD_INVALID, status=422)
    kind, _, raw_id = board_key.partition(":")
    board = board_service.resolve(request, kind, int(raw_id) if raw_id else None)
    rules.require_shared(board)
    board_service.require_admin(request, board)
    steps = template.payload if isinstance(template.payload, dict) else {}
    trigger, conditions, actions, removed = catalog.strip_foreign(board, template.kind, steps)
    return {"kind": template.kind, "name": template.name, "icon": template.icon,
            "trigger": trigger, "conditions": conditions, "actions": actions,
            "enabled": True, "removed": removed}
