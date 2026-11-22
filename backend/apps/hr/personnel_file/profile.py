"""Подбор документов личного дела по данным сотрудника.

Категории дела (``catalog.CATEGORIES``) раньше ставились только галочками.
Теперь часть из них выводится из того, что уже записано:

* ``underage`` — из даты рождения и даты приёма: принят(а) младше 18 лет;
* ``foreign`` — из вида гражданства карточки (``EmployeeCard.citizenship_kind``),
  а если он пуст — из текста гражданства, но только как «гражданин РК»
  (любой другой текст — «не определено»: ложного иностранца быть не должно);
* ``military`` — из раздела «Воинский учёт» (``MilitaryRecord``), а без него —
  из пола и возраста: мужчина от 18 лет. Предельных возрастов запаса подбор
  не угадывает (их не удалось подтвердить): «не состоит» кадровик ставит в
  разделе «Воинский учёт», и запись решает;
* ``mol``, ``secret``, ``minors``, ``medical``, ``dispensary`` — из должности
  (``Position.personnel_file_categories``);
* ``part_time`` и ``remote`` — из действующих трудовых договоров (этап 3):
  внешнее совместительство и дистанционный или комбинированный формат.

Правило разрешения одно: **есть данные — решают данные**, ручная отметка
игнорируется (категория ``locked``) — иначе устаревшая отметка «младше 18» у
30-летнего держала бы в деле лишний документ. **Данных нет — решает ручная
отметка**, как раньше. Должность только добавляет: «нет» у должности ручную
отметку не снимает (замещающий кассира тоже может быть МОЛ).

``reason`` объясняет источник и НЕ содержит значений: дело видит и тот, кому
паспортные данные (дата рождения, гражданство) закрыты, — ему достаточно знать,
что категория выведена «по дате рождения», а не сколько человеку лет.

«Сегодня» — ``timezone.localdate()``, как во всём ``hr`` (сторож
``apps/core/tests/test_platform_today.py``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date

from django.core.exceptions import ObjectDoesNotExist
from django.utils import timezone

from apps.hr.models import (
    CitizenshipKind, Employee, EmploymentType, Gender, MilitaryStatus, WorkMode,
)
from apps.hr.personnel_file import catalog

#: Совершеннолетие: младше — категория ``underage``; с него мужчина без записи
#: о воинском учёте считается подлежащим учёту.
ADULT_AGE = 18
#: До этого возраста на дату приёма нужно согласие родителя (ст. 31 ТК РК).
CONSENT_AGE = 16

SOURCE_CARD = "card"
SOURCE_MILITARY = "military"
SOURCE_POSITION = "position"
SOURCE_CONTRACT = "contract"
SOURCE_MANUAL = "manual"

REMOTE_MODES = frozenset({WorkMode.REMOTE.value, WorkMode.COMBINED.value})

#: Статусы воинского учёта, при которых сведения вносятся в Т-2.
ON_MILITARY_REGISTER = frozenset({MilitaryStatus.LIABLE.value, MilitaryStatus.CONSCRIPT.value})

# «Казахстан», «Республика Казахстан», «Қазақстан», «Kazakhstan», «РК», «KZ».
_KZ_TEXT = re.compile(r"казахстан|қазақстан|kazakh|^\s*(рк|kz)\s*$", re.IGNORECASE)


def age_on(birth: date, on: date) -> int:
    """Полных лет на дату ``on``."""
    return on.year - birth.year - ((on.month, on.day) < (birth.month, birth.day))


def recognize_citizenship(text: str | None) -> str | None:
    """Текст гражданства → ``kz`` или ``None`` («не определено»)."""
    if text and _KZ_TEXT.search(text):
        return CitizenshipKind.KZ.value
    return None


@dataclass(frozen=True)
class Profile:
    """Данные сотрудника, от которых зависит состав дела."""

    gender: str | None
    birth_date: date | None
    age: int | None
    age_at_hire: int | None
    citizenship_kind: str | None   # явный выбор в карточке
    citizenship_text: str | None   # страна текстом
    citizenship: str | None        # итог: явный вид или распознанный «kz»; None — не определено
    military_status: str | None    # None — записи «Воинский учёт» нет
    military_document: bool
    position_title: str | None
    position_categories: frozenset[str]
    # Действующие трудовые договоры: есть ли они, и что в их условиях.
    contract_known: bool = False
    external_part_time: bool = False
    remote_work: bool = False


@dataclass(frozen=True)
class Resolved:
    """Итог по категории: отмечена ли, откуда это известно и можно ли её
    переключить вручную."""

    code: str
    selected: bool
    source: str | None
    reason: str
    locked: bool


def _related(employee: Employee, name: str):
    """Обратная связь один-к-одному или ``None``, если строки нет."""
    try:
        return getattr(employee, name)
    except ObjectDoesNotExist:
        return None


def profile_for(employee: Employee, *, today: date | None = None) -> Profile:
    """Профиль по карточке, разделу «Воинский учёт» и должности сотрудника.

    Реестр зовёт это для всех сотрудников компании — выборка там идёт с
    ``select_related("card", "military_record", "position")`` и
    ``prefetch_related("employment_contracts")``, и здесь нет ни одного своего
    запроса.
    """
    today = today or timezone.localdate()
    card = _related(employee, "card")
    military = _related(employee, "military_record")
    position = employee.position if employee.position_id else None
    # Действующий договор — не прекращённый на сегодня (прекращение в будущем
    # — ещё действует).
    contracts = [c for c in employee.employment_contracts.all()
                 if not c.terminated_at or c.terminated_at > today]

    birth = card.birth_date if card else None
    # Дата рождения позже сегодняшней или даты приёма — опечатка, а не
    # младенец на работе: возраст считаем неизвестным.
    age = age_on(birth, today) if birth and birth <= today else None
    hire = employee.hire_date
    age_at_hire = age_on(birth, hire) if birth and hire and birth <= hire else None

    kind = card.citizenship_kind if card else None
    text = card.citizenship if card else None
    raw_categories = (position.personnel_file_categories if position else None) or []
    return Profile(
        gender=card.gender if card else None,
        birth_date=birth,
        age=age,
        age_at_hire=age_at_hire,
        citizenship_kind=kind or None,
        citizenship_text=text or None,
        citizenship=(kind or None) or recognize_citizenship(text),
        military_status=military.status if military else None,
        military_document=bool(military and (military.document or "").strip()),
        position_title=position.title if position else None,
        position_categories=frozenset(
            c for c in raw_categories if c in catalog.POSITION_CATEGORIES),
        contract_known=bool(contracts),
        external_part_time=any(
            c.employment_type == EmploymentType.EXTERNAL_PART_TIME for c in contracts),
        remote_work=any(c.work_mode in REMOTE_MODES for c in contracts),
    )


def _manual(code: str, manual: set[str]) -> Resolved:
    selected = code in manual
    return Resolved(code, selected, SOURCE_MANUAL if selected else None,
                    "отмечено вручную" if selected else "", False)


def _resolve(code: str, profile: Profile, manual: set[str]) -> Resolved:
    if code == "underage" and profile.age_at_hire is not None:
        return Resolved(code, profile.age_at_hire < ADULT_AGE, SOURCE_CARD,
                        "по дате рождения", True)
    if code == "foreign" and profile.citizenship is not None:
        return Resolved(code, profile.citizenship != CitizenshipKind.KZ.value, SOURCE_CARD,
                        "по гражданству", True)
    if code == "military":
        if profile.military_status is not None:
            return Resolved(code, profile.military_status in ON_MILITARY_REGISTER,
                            SOURCE_MILITARY, "по разделу «Воинский учёт»", True)
        if (profile.gender == Gender.MALE.value and profile.age is not None
                and profile.age >= ADULT_AGE):
            return Resolved(code, True, SOURCE_CARD, "по полу и возрасту", True)
    if code == "part_time" and profile.contract_known:
        return Resolved(code, profile.external_part_time, SOURCE_CONTRACT,
                        "по трудовому договору", True)
    if code == "remote" and profile.contract_known:
        return Resolved(code, profile.remote_work, SOURCE_CONTRACT,
                        "по трудовому договору", True)
    if code in profile.position_categories:
        return Resolved(code, True, SOURCE_POSITION,
                        f"по должности «{profile.position_title}»", True)
    return _manual(code, manual)


def resolve_categories(profile: Profile, manual: set[str]) -> list[Resolved]:
    """Все категории каталога в его порядке."""
    return [_resolve(c.code, profile, manual) for c in catalog.CATEGORIES]


def condition_met(item: catalog.Item, profile: Profile) -> bool | None:
    """Особое условие пункта: ``True``/``False``, а ``None`` — данных для
    проверки нет, решает правило пункта."""
    if item.condition == catalog.HIRED_UNDER_16:
        if profile.age_at_hire is None:
            return None
        return profile.age_at_hire < CONSENT_AGE
    return None


def auto_done(item: catalog.Item, profile: Profile) -> bool:
    """Закрыт ли пункт без файла, который выводится из данных."""
    if item.auto == catalog.AUTO_MILITARY:
        return profile.military_status in ON_MILITARY_REGISTER and profile.military_document
    return False


def profile_out(profile: Profile, *, visible: bool) -> dict:
    """Блок «Анкета для подбора» ответа дела.

    Пол, дата рождения и гражданство — секция карточки под узлом
    ``hr.employees.passport``: без права на неё значения не отдаются
    (``visible=False``), а подбор по ним всё равно считается.
    """
    def shown(value):
        return value if visible else None

    return {
        "visible": visible,
        "gender": shown(profile.gender),
        "birth_date": shown(profile.birth_date.isoformat() if profile.birth_date else None),
        "age": shown(profile.age),
        "age_at_hire": shown(profile.age_at_hire),
        "citizenship_kind": shown(profile.citizenship_kind),
        "citizenship_text": shown(profile.citizenship_text),
        # Вид не выбран, но текст «Казахстан» распознан как гражданин РК.
        "citizenship_recognized": shown(profile.citizenship_kind is None
                                        and profile.citizenship is not None),
        "military_known": profile.military_status is not None,
        "contract_known": profile.contract_known,
        "position_title": profile.position_title,
        "position_categories": [c for c in catalog.POSITION_CATEGORIES
                                if c in profile.position_categories],
    }
