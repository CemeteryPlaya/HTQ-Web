"""Регистрация кадровых документов: номера, журналы, настройки журналов.

Учёт по запросу финансового директора (20.11): у кадрового документа есть
регистрационный номер вида «12-к» — порядковый в журнале с начала года плюс
индекс журнала. Номер ставит не согласование, а кадровик кнопкой
«Зарегистрировать» у утверждённого документа (поощрение не согласуется — его
регистрируют в любой момент): у согласований кадровых предметов нет
автоматических эффектов, кроме записи приказа в кадровую историю (сторож
``test_only_the_personnel_order_has_an_automatic_effect``).

Журналы и документы в них (умолчания — подтвердить у ФД):

=============  =====  ===================================  ===================
журнал         индекс документы                            хранение журнала
=============  =====  ===================================  ===================
personnel      к      приказы о приёме, переводе,          75 лет ЭПК (п. 12
                      увольнении                           пп. 2 Перечня 279-НҚ)
leave          о      заявления на отпуск, график отпусков 5 лет (п. 12 пп. 3)
trip           км     командировки                         5 лет (п. 12 пп. 3)
incentive      п      премии, поощрения                    5 лет (п. 12 пп. 3)
discipline     в      взыскания                            5 лет (п. 12 пп. 3)
=============  =====  ===================================  ===================

Номер выдаёт атомарный upsert счётчика ``DocSequence`` (копия
``bpp/services/core/numbering.py``: у каждой аппки своя таблица номеров).
Счётчик растёт в транзакции регистрации, поэтому откат регистрации откатывает
и номер — пропуски в журнале появляются только от номеров, заданных вручную.
Аннулированный номер в журнале остаётся и повторно не выдаётся.

Модуль не знает описаний типов документов (``hr_documents_service.DocSpec``):
ключ типа, журнал и заголовок передаёт вызывающий — так нет кругового импорта.
"""

from __future__ import annotations

from datetime import date

from django.db import IntegrityError, connection, transaction
from django.utils import timezone

from apps.hr.models import DocRegistration, DocSequence, OrgSettings, RegistrationJournal
from htqweb.http import ApiError

#: (индекс, название) журнала по умолчанию.
JOURNAL_DEFAULTS: dict[str, tuple[str, str]] = {
    RegistrationJournal.PERSONNEL.value: ("к", "Приказы по личному составу"),
    RegistrationJournal.LEAVE.value: ("о", "Отпуска"),
    RegistrationJournal.TRIP.value: ("км", "Командировки"),
    RegistrationJournal.INCENTIVE.value: ("п", "Поощрения"),
    RegistrationJournal.DISCIPLINE.value: ("в", "Взыскания"),
}
#: Узлы прав, по которым журнал виден: тот, кто видит документы журнала.
JOURNAL_NODES: dict[str, str] = {
    RegistrationJournal.PERSONNEL.value: "hr.orders",
    RegistrationJournal.LEAVE.value: "hr.absences",
    RegistrationJournal.TRIP.value: "hr.absences",
    RegistrationJournal.INCENTIVE.value: "hr.incentives",
    RegistrationJournal.DISCIPLINE.value: "hr.incentives",
}
#: Срок хранения журнала регистрации — подпись в выгрузке.
JOURNAL_STORAGE: dict[str, str] = {
    RegistrationJournal.PERSONNEL.value: "75 лет ЭПК (п. 12 пп. 2 Перечня № 279-НҚ)",
    RegistrationJournal.LEAVE.value: "5 лет (п. 12 пп. 3 Перечня № 279-НҚ)",
    RegistrationJournal.TRIP.value: "5 лет (п. 12 пп. 3 Перечня № 279-НҚ)",
    RegistrationJournal.INCENTIVE.value: "5 лет (п. 12 пп. 3 Перечня № 279-НҚ)",
    RegistrationJournal.DISCIPLINE.value: "5 лет (п. 12 пп. 3 Перечня № 279-НҚ)",
}
APPROVED = "approved"
GAPS_SHOWN = 200
_INDEX_KEY = "hr_docs.journal.{code}.index"
_TITLE_KEY = "hr_docs.journal.{code}.title"
#: Бухгалтерия принимает только зарегистрированный документ (этап B; по
#: умолчанию — да, подтвердить у ФД). Хранится только отключение: «0».
_PAYROLL_REGISTRATION_KEY = "hr_docs.payroll.require_registration"


class RegistrationError(ApiError):
    def __init__(self, detail: str, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status


# ── настройки журналов ──────────────────────────────────────────────────────

def _settings_map() -> dict[str, str]:
    keys = [template.format(code=code) for code in JOURNAL_DEFAULTS
            for template in (_INDEX_KEY, _TITLE_KEY)]
    return dict(OrgSettings.objects.filter(key__in=keys).values_list("key", "value"))


def journal_settings() -> dict[str, dict]:
    stored = _settings_map()
    out = {}
    for code, (index, title) in JOURNAL_DEFAULTS.items():
        out[code] = {
            "code": code,
            "index": stored.get(_INDEX_KEY.format(code=code)) or index,
            "title": stored.get(_TITLE_KEY.format(code=code)) or title,
            "default_index": index, "default_title": title,
            "storage": JOURNAL_STORAGE[code], "node": JOURNAL_NODES[code],
        }
    return out


def _set_setting(key: str, value: str, description: str) -> None:
    value = (value or "").strip()
    if value:
        OrgSettings.objects.update_or_create(key=key, defaults={"value": value,
                                                                "description": description})
    else:
        OrgSettings.objects.filter(key=key).delete()


@transaction.atomic
def set_journal_settings(journals: dict[str, dict]) -> dict[str, dict]:
    """``{код: {index?, title?, start?: {year, number}}}``; ``None`` — не трогать,
    пустая строка — вернуть умолчание. ``start`` — последний номер, выданный
    на бумаге до запуска системы в этом году: следующий номер будет на один
    больше, а номера до него не считаются пропусками."""
    current = journal_settings()
    for code, data in journals.items():
        if data.get("index") is not None:
            index = data["index"].strip()
            effective = index or current[code]["default_index"]
            taken = [other for other, row in current.items()
                     if other != code and row["index"] == effective]
            if taken:
                raise RegistrationError(
                    f"Индекс «{effective}» уже у журнала «{current[taken[0]]['title']}»", 409)
            _set_setting(_INDEX_KEY.format(code=code), index,
                         f"Кадровые документы: индекс журнала «{current[code]['default_title']}»")
            current = journal_settings()
        if data.get("title") is not None:
            _set_setting(_TITLE_KEY.format(code=code), data["title"],
                         f"Кадровые документы: название журнала «{current[code]['default_title']}»")
        if data.get("start") is not None:
            _set_base(code, data["start"]["year"], data["start"]["number"])
    return journal_settings()


def payroll_requires_registration() -> bool:
    """Передавать в «Начисления» можно только документ с номером?"""
    return OrgSettings.objects.filter(key=_PAYROLL_REGISTRATION_KEY,
                                      value="0").first() is None


def set_payroll_requires_registration(value: bool) -> None:
    _set_setting(_PAYROLL_REGISTRATION_KEY, "" if value else "0",
                 "Кадровые документы: бухгалтерия принимает только зарегистрированные (0 — нет)")


# ── счётчик ─────────────────────────────────────────────────────────────────

def _table() -> str:
    return connection.ops.quote_name(DocSequence._meta.db_table)


def _next_seq(journal: str, year: int) -> int:
    table = _table()
    with connection.cursor() as cursor:
        cursor.execute(
            f"INSERT INTO {table} (journal, year, last, base) VALUES (%s, %s, 1, 0) "
            f"ON CONFLICT (journal, year) DO UPDATE SET last = {table}.last + 1 "
            f"RETURNING last", [journal, year])
        return cursor.fetchone()[0]


def _bump_to(journal: str, year: int, seq: int) -> None:
    """Номер вручную: счётчик не ниже него, чтобы следующий автоматический не
    совпал с ручным."""
    table = _table()
    with connection.cursor() as cursor:
        cursor.execute(
            f"INSERT INTO {table} (journal, year, last, base) VALUES (%s, %s, %s, 0) "
            f"ON CONFLICT (journal, year) DO UPDATE SET last = GREATEST({table}.last, EXCLUDED.last)",
            [journal, year, seq])


def _set_base(journal: str, year: int, base: int) -> None:
    table = _table()
    with connection.cursor() as cursor:
        cursor.execute(
            f"INSERT INTO {table} (journal, year, last, base) VALUES (%s, %s, %s, %s) "
            f"ON CONFLICT (journal, year) DO UPDATE SET base = EXCLUDED.base, "
            f"last = GREATEST({table}.last, EXCLUDED.base)",
            [journal, year, base, base])


# ── регистрации ─────────────────────────────────────────────────────────────

def label(reg: DocRegistration) -> str:
    """«№ 12-к от 20.11.2026» — так номер пишется в кадровой истории и Т-2."""
    return f"№ {reg.number} от {reg.reg_date:%d.%m.%Y}"


def live(doc: str, object_id: int) -> DocRegistration | None:
    return DocRegistration.objects.filter(doc=doc, object_id=object_id,
                                          annulled_at__isnull=True).first()


def live_map(doc: str, ids) -> dict[int, DocRegistration]:
    """Действующие регистрации пачкой — одним запросом на список."""
    ids = list(ids)
    if not ids:
        return {}
    return {reg.object_id: reg for reg in DocRegistration.objects.filter(
        doc=doc, object_id__in=ids, annulled_at__isnull=True)}


def reg_out(reg: DocRegistration | None, settings: dict | None = None) -> dict | None:
    if reg is None:
        return None
    titles = settings or journal_settings()
    return {
        "id": reg.pk, "journal": reg.journal,
        "journal_title": titles[reg.journal]["title"] if reg.journal in titles else reg.journal,
        "number": reg.number, "reg_date": reg.reg_date.isoformat(), "label": label(reg),
        "manual": reg.manual,
    }


def assert_not_registered(doc: str, object_id: int) -> None:
    reg = live(doc, object_id)
    if reg is not None:
        raise RegistrationError(
            f"Документ зарегистрирован ({label(reg)}). Чтобы изменить или удалить его, "
            f"сначала аннулируйте регистрацию.", 409)


def register(*, doc: str, obj, journal: str, title: str, employee_id: int | None,
             approvable: bool, user_id: int | None, reg_date: date | None = None,
             seq: int | None = None, may_override: bool = False) -> DocRegistration:
    """Зарегистрировать документ. Вызывать в транзакции, держа строку документа
    под блокировкой (``hr_documents_service.register_doc``).

    ``may_override`` — руководитель кадровой службы: только он задаёт номер
    вручную и регистрирует задним числом (перенос бумажного журнала)."""
    if approvable and obj.approval_state != APPROVED:
        raise RegistrationError(
            "Зарегистрировать можно только утверждённый документ: сначала проведите его "
            "через согласование.", 409)
    existing = live(doc, obj.pk)
    if existing is not None:
        raise RegistrationError(f"Документ уже зарегистрирован: {label(existing)}", 409)
    today = timezone.localdate()
    reg_date = reg_date or today
    if reg_date > today:
        raise RegistrationError("Дата регистрации не может быть в будущем")
    if reg_date < today and not may_override:
        raise RegistrationError(
            "Регистрировать задним числом может руководитель кадровой службы", 403)
    if seq is not None and not may_override:
        raise RegistrationError("Номер вручную задаёт руководитель кадровой службы", 403)

    index = journal_settings()[journal]["index"]
    year = reg_date.year
    manual = seq is not None
    if manual:
        if DocRegistration.objects.filter(journal=journal, year=year, seq=seq).exists():
            raise RegistrationError(f"Номер {seq}-{index} за {year} год уже занят", 409)
        _bump_to(journal, year, seq)
    else:
        seq = _next_seq(journal, year)
    try:
        with transaction.atomic():
            return DocRegistration.objects.create(
                journal=journal, year=year, seq=seq, number=f"{seq}-{index}",
                reg_date=reg_date, doc=doc, object_id=obj.pk, employee_id=employee_id,
                title=title[:500], registered_by=user_id, manual=manual)
    except IntegrityError:
        raise RegistrationError(f"Номер {seq}-{index} за {year} год уже занят", 409) from None


def annul(*, doc: str, object_id: int, reason: str, user_id: int | None) -> DocRegistration:
    reg = (DocRegistration.objects.select_for_update()
           .filter(doc=doc, object_id=object_id, annulled_at__isnull=True).first())
    if reg is None:
        raise RegistrationError("Документ не зарегистрирован", 409)
    reg.annulled_at = timezone.now()
    reg.annulled_by = user_id
    reg.annul_reason = reason.strip()[:500]
    reg.save(update_fields=["annulled_at", "annulled_by", "annul_reason", "updated_at"])
    return reg


# ── журнал ──────────────────────────────────────────────────────────────────

def journal_out(journal: str, year: int, *, urls: dict[str, str]) -> dict:
    """Журнал за год: записи по номеру, пропуски номеров, аннулированные.

    ``urls`` — ключ типа документа → адрес экрана (из описаний типов), чтобы
    строка журнала вела на документ."""
    settings = journal_settings()[journal]
    sequence = DocSequence.objects.filter(journal=journal, year=year).first()
    base = sequence.base if sequence else 0
    last = sequence.last if sequence else 0
    regs = list(DocRegistration.objects.filter(journal=journal, year=year)
                .select_related("employee").order_by("seq"))
    used = {reg.seq for reg in regs}
    rows = []
    for reg in regs:
        employee = reg.employee
        rows.append({
            "id": reg.pk, "seq": reg.seq, "number": reg.number,
            "reg_date": reg.reg_date.isoformat(), "doc": reg.doc, "object_id": reg.object_id,
            "url": f"{urls[reg.doc]}/{reg.object_id}" if reg.doc in urls else None,
            "title": reg.title,
            "employee_id": reg.employee_id,
            "employee_name": (" ".join(p for p in (employee.last_name, employee.first_name,
                                                   employee.middle_name) if p)
                              if employee else ""),
            "personnel_number": employee.personnel_number if employee else None,
            "manual": reg.manual,
            "annulled_at": reg.annulled_at.isoformat() if reg.annulled_at else None,
            "annul_reason": reg.annul_reason,
        })
    gaps = [n for n in range(base + 1, last + 1) if n not in used]
    # Пропусков бывает много только от ошибочного ручного номера — экрану
    # хватит начала списка и их числа.
    return {**settings, "year": year, "base": base, "last": last, "rows": rows,
            "gaps": gaps[:GAPS_SHOWN], "gaps_count": len(gaps)}
