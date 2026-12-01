"""Приказ о приёме при создании карточки сотрудника (волна 3, п.17, спека §2.3).

Сотрудник, заведённый в кадрах через ``POST employees/``, сразу получает
приказ о приёме на согласовании — или карточка связывается с приказом,
который кадровик завёл раньше на кандидата без карточки. Это второй
автоматический эффект кадров, и он осознанный (G-19): живёт в оркестрации
вьюхи ``_create_employee`` и здесь, а не в ``employee_service.create_employee`` —
импорт из учёток, демо-сиды и прямые вызовы сервиса приказов не заводят.

Права (``view`` и ``edit`` на ``hr.orders``) для связи проверяет вьюха; всё
остальное — блокировка приказа, проверки состояния и совпадения, запись,
снимок регистрации, история — здесь.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal

from django.db.models import Value
from django.db.models.functions import Lower, Replace

from apps.core.services import ServiceDisabled
from apps.hr import approval_hooks
from apps.hr.models import (
    DocRegistration, Employee, EmployeeCard, PersonnelHistory, PersonnelOrder, PersonnelOrderKind,
)
from apps.hr.services import approval_service
from apps.hr.services import hr_documents_service as hr_docs
from apps.hr.services import registration_service as reg_svc
from apps.signoff import interface as signoff
from htqweb.fallback import fallback

SUBJECT_TYPE = PersonnelOrder.SIGNOFF_SUBJECT_TYPE
_DRAFT = signoff.ApprovalState.DRAFT
_PENDING = signoff.ApprovalState.PENDING
_APPROVED = signoff.ApprovalState.APPROVED
_REJECTED = signoff.ApprovalState.REJECTED
_CANCELLED = "cancelled"

UNAVAILABLE_TEXT = "Этот приказ о приёме недоступен для связи — обновите список"
MISMATCH_TEXT = "Отдел или должность приказа не совпадают с карточкой"
FORBIDDEN_TEXT = "Связать карточку с приказом может тот, кто ведёт кадровые приказы"
AUTO_BASIS = "Создан автоматически при вводе сотрудника"
SUBMIT_FAILED_TEXT = "Не удалось отправить приказ на согласование"

#: Сколько строк SQL-отбора уходит в сравнение по словам: после отбора по
#: фамилии и имени это защита, а не обычный путь.
SQL_CAP = 200
#: Сколько найденных приказов отдаёт поиск (новые первыми).
LIMIT = 20


# ── исключения связи ────────────────────────────────────────────────────────
#
# Своя иерархия, а не ValueError/PermissionError/ApiError: вокруг atomic() во
# вьюхе стоят широкие ветки ``except PermissionError → 403`` и
# ``except ValueError → 422``, и наследник ValueError превратил бы 409 в 422, а
# наследник ApiError ответил бы мимо ветки вьюхи без кода ошибки. Вьюха ловит
# ``HireOrderError`` ПЕРВОЙ веткой, и выход из atomic() откатывает карточку и
# удаление черновика.

class HireOrderError(Exception):
    status = 409
    code = ""

    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


class HireOrderUnavailable(HireOrderError):
    code = "hire_order_unavailable"


class HireOrderMismatch(HireOrderError):
    code = "hire_order_mismatch"


@dataclass(frozen=True)
class LinkResult:
    order: PersonnelOrder
    #: Запись кадровой истории написана самой связью (приказ уже утверждён).
    history_written: bool
    #: Неотозванный черновик — вьюха отправит его на согласование после транзакции.
    needs_submit: bool


# ── отозванные ──────────────────────────────────────────────────────────────

def _withdrawn_ids(draft_ids: list[int]) -> set[int]:
    """Черновики из ``draft_ids``, чей последний процесс отозван.

    У объекта отзыв неотличим от черновика (оба ``draft``), различает
    процесс. Один запрос на пачку; пустая пачка — ни запроса, ни подмены.
    Выключенный ``signoff`` — отозванные не отсеиваются (штатная деградация:
    связь с ``rejected`` сервер всё равно не даст, а отозванный черновик
    править можно)."""
    if not draft_ids:
        return set()
    try:
        states = signoff.latest_process_states(SUBJECT_TYPE, draft_ids)
    except ServiceDisabled as exc:
        states = fallback(
            "hr.hire_order.process_states_unavailable", {},
            reason="состояния согласования недоступны — отозванные приказы не отсеяны",
            exc=exc, expected=True)
    return {int(key) for key, state in states.items() if state == _CANCELLED}


# ── связь ───────────────────────────────────────────────────────────────────

def link(order_id: int, employee: Employee, ctx: hr_docs.Ctx) -> LinkResult:
    """Связать новую карточку с заведённым на кандидата приказом о приёме.

    Зовётся в транзакции создания карточки, после ``_apply_card_t2``. Приказ
    запирается ``SELECT … FOR UPDATE OF "hr_personnelorder"`` в области
    вызывающего: так связь и утверждение того же приказа не разминутся
    (``approval_hooks.write_order_history`` берёт ту же строку под той же
    блокировкой). Запись — только ``employee`` мимо ``assert_editable`` и
    мимо правки приказа: связь лишь называет того же человека карточкой,
    содержание приказа, под которым собраны подписи, не меняется.
    """
    try:
        order = hr_docs.get(hr_docs.SPECS["orders"], order_id, ctx, lock=True)
    except hr_docs.DocError:
        raise HireOrderUnavailable(UNAVAILABLE_TEXT) from None
    if (order.kind != PersonnelOrderKind.HIRE or order.employee_id is not None
            or order.approval_state == _REJECTED):
        raise HireOrderUnavailable(UNAVAILABLE_TEXT)
    if order.approval_state == _DRAFT and order.pk in _withdrawn_ids([order.pk]):
        raise HireOrderUnavailable(UNAVAILABLE_TEXT)
    if (order.department_id != employee.department_id
            or order.position_id != employee.position_id):
        raise HireOrderMismatch(MISMATCH_TEXT)

    order.employee = employee
    order.save(update_fields=["employee", "updated_at"])
    # Снимок сотрудника в регистрациях этого приказа (и аннулированных):
    # журнал регистрации берёт ФИО и табельный номер только из снимка.
    # ``doc="orders"`` обязателен — ``object_id`` повторяется у разных типов.
    DocRegistration.objects.filter(doc="orders", object_id=order.pk,
                                   employee__isnull=True).update(employee_id=employee.pk)
    history_written = (approval_hooks.write_order_history(order.pk)
                       if order.approval_state == _APPROVED else False)
    return LinkResult(order=order, history_written=history_written,
                      needs_submit=order.approval_state == _DRAFT)


# ── создание и отправка ─────────────────────────────────────────────────────

def create_for(employee: Employee) -> PersonnelOrder:
    """Новый приказ о приёме на только что созданную карточку — в той же
    транзакции. Оклад — ``EmployeeCard.salary`` после ``_apply_card_t2`` (уже
    проверенный ``Decimal``: секцию прислал только держатель права на оклад),
    иначе ``0``. Права на ``hr.orders`` не нужно: это эффект создания
    карточки, а не ручное заведение приказа (G-19)."""
    card = EmployeeCard.objects.filter(employee_id=employee.pk).only("salary").first()
    salary = card.salary if card is not None and card.salary is not None else Decimal("0")
    return PersonnelOrder.objects.create(
        kind=PersonnelOrderKind.HIRE, employee=employee, candidate_name="",
        department_id=employee.department_id, position_id=employee.position_id,
        effective_date=employee.hire_date, salary=salary, basis=AUTO_BASIS, comment="")


#: Ожидаемые отказы движка — те же, что ``submit_subject`` отдаёт 409: код без
#: подмены. Классы друг в друга не вложены, порядок не важен.
_KNOWN_REFUSALS: tuple[tuple[type[Exception], str], ...] = (
    (signoff.RouteNotConfigured, "route_not_configured"),
    (signoff.RouteUnusable, "route_unusable"),
    (ServiceDisabled, "service_disabled"),
    (signoff.AlreadyInApproval, "submit_failed"),
    (signoff.SubjectLocked, "submit_failed"),
)
_KNOWN_CLASSES = tuple(cls for cls, _code in _KNOWN_REFUSALS)


def submit(order_id: int, *, actor_id: int | None) -> dict | None:
    """Отправить приказ на согласование; ``None`` — ушёл без ошибок, иначе
    ``{"code", "detail"}``.

    Зовётся ПОСЛЕ транзакции создания карточки, синхронно: карточка, приказ
    и связь уже закоммичены, и отказ отправки их не откатывает. 500 здесь
    недопустим — повтор формы упёрся бы в «почта занята», — поэтому прочие
    исключения идут через ``fallback`` (в ``strict`` он поднимет
    ``FallbackNotAllowed``, это его контракт). Ушёл ли приказ на самом деле,
    вызывающий узнаёт по перечитанному состоянию (``outcome``), а не по этому
    ответу: исключение может прийти и после коммита процесса.
    """
    try:
        approval_service.submit_for_approval(SUBJECT_TYPE, order_id, actor_id=actor_id)
    except _KNOWN_CLASSES as exc:
        code = next(code for cls, code in _KNOWN_REFUSALS if isinstance(exc, cls))
        return {"code": code, "detail": str(exc)}
    except Exception as exc:  # noqa: BLE001 — неожиданный сбой идёт через fallback
        fallback("hr.hire_order.submit_failed", None, reason="автоприказ о приёме не отправлен",
                 exc=exc, order_id=order_id)
        return {"code": "submit_failed", "detail": SUBMIT_FAILED_TEXT}
    return None


def outcome(order_id: int, *, linked: bool, error: dict | None) -> dict:
    """Ключ ``hire_order`` ответа ``POST employees/`` — перечитанный из базы.

    Только ``state`` говорит, ушёл ли приказ: при ``pending`` ключа ``error``
    нет никогда (исключение после коммита процесса, приказ отправил кто-то
    другой). ``history_written`` — факт записи истории, а не предположение:
    её пишет и связь с утверждённым, и колбэк утверждения, если движок
    утвердил приказ прямо на запуске."""
    state = (PersonnelOrder.objects.filter(pk=order_id)
             .values_list("approval_state", flat=True).first())
    out = {
        "id": order_id,
        "state": state,
        "linked": linked,
        "history_written": PersonnelHistory.objects.filter(source_order_id=order_id).exists(),
        "registration": reg_svc.reg_out(reg_svc.live("orders", order_id)),
    }
    if error is not None and state != _PENDING:
        out["error"] = error
    return out


# ── поиск заведённых приказов ───────────────────────────────────────────────

_SPACES = re.compile(r"\s+")


def norm(text: str | None) -> str:
    """Нижний регистр, ``ё`` → ``е``, пробелы по краям сняты, внутренние серии
    пробельных символов — один пробел."""
    return _SPACES.sub(" ", (text or "").lower().replace("ё", "е").strip())


def words(text: str | None) -> list[str]:
    value = norm(text)
    return value.split(" ") if value else []


def _sql_pattern(last_words: list[str], first_words: list[str]) -> str:
    """Регулярное выражение отбора по началу строки: слова фамилии, затем
    имени; в начале и между ними — любые не-буквы, после имени — не-буква или
    конец строки. Точное надмножество сравнения по словам в Python (пробельные
    символы — не буквы) при ``LC_CTYPE`` базы, знающем кириллицу; короткая
    фамилия («Ли») не тянет «Лихановых» в потолок отбора. ``re.escape`` ставит
    обратную косую только перед не-буквенно-цифровыми символами, а в ARE
    Postgres она перед таким символом значит сам символ."""
    body = "[^[:alpha:]]+".join(re.escape(word) for word in last_words + first_words)
    return "^[^[:alpha:]]*" + body + "([^[:alpha:]]|$)"


def _normalized(qs):
    """ФИО кандидата в нижнем регистре с ``ё`` = ``е`` — в SQL (``_cn``)."""
    return qs.annotate(_cn=Replace(Lower("candidate_name"), Value("ё"), Value("е")))


def _matches(candidate_name: str, last_words: list[str], first_words: list[str],
             middle: str) -> bool:
    cw = words(candidate_name)
    k = len(last_words) + len(first_words)
    if cw[:len(last_words)] != last_words or cw[len(last_words):k] != first_words:
        return False
    # Отчество не задано хотя бы с одной стороны — подходит; иначе хвост
    # совпадает целиком (составное «Ахмед оглы» — несколько слов).
    return middle == "" or len(cw) == k or " ".join(cw[k:]) == middle


def _candidate_out(order: PersonnelOrder, registration, settings: dict, can_link: bool) -> dict:
    # Оклад не отдаётся: поиск видит и тот, кому оклад не положен.
    return {
        "id": order.pk,
        "candidate_name": order.candidate_name,
        "effective_date": order.effective_date.isoformat() if order.effective_date else None,
        "created_at": order.created_at.isoformat() if order.created_at else None,
        "approval_state": order.approval_state,
        "registration": reg_svc.reg_out(registration, settings),
        "position_id": order.position_id,
        "position_name": order.position.title,
        "department_id": order.department_id,
        "department_title": order.department.name,
        "can_link": can_link,
    }


def find_candidates(ctx: hr_docs.Ctx, *, last_name: str, first_name: str, middle_name: str,
                    can_link: bool) -> list[dict]:
    """Заведённые на кандидата приказы о приёме, подходящие под ФИО.

    Порядок шагов — контракт (спека §2.3 п.1): (1) SQL-отбор по началу строки
    в области вызывающего, не больше ``SQL_CAP`` строк, новые первыми;
    (2) сравнение по словам в Python; (3) отсев отозванных — один вызов
    ``latest_process_states`` и только с черновиками шага 2; (4) срез до
    ``LIMIT``; (5) регистрация пачкой. Пустые фамилия или имя — пусто без
    запросов."""
    last_words, first_words = words(last_name), words(first_name)
    if not last_words or not first_words:
        return []
    middle = norm(middle_name)
    rows = (_normalized(hr_docs.visible(hr_docs.SPECS["orders"], ctx)
                        .filter(kind=PersonnelOrderKind.HIRE, employee__isnull=True)
                        .exclude(approval_state=_REJECTED))
            .filter(_cn__regex=_sql_pattern(last_words, first_words))
            .order_by("-created_at", "-id"))[:SQL_CAP]
    matched = [order for order in rows
               if _matches(order.candidate_name, last_words, first_words, middle)]
    withdrawn = _withdrawn_ids([order.pk for order in matched if order.approval_state == _DRAFT])
    found = [order for order in matched if order.pk not in withdrawn][:LIMIT]
    if not found:
        return []
    regs = reg_svc.live_map("orders", [order.pk for order in found])
    settings = reg_svc.journal_settings()
    return [_candidate_out(order, regs.get(order.pk), settings, can_link) for order in found]
