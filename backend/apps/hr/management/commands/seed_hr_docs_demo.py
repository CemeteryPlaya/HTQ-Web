"""Демо-данные «Кадровых документов»: файлы, печать и ознакомление (пункт 2).

    manage.py seed_hr_docs_demo --company <slug> [--actor ID] [--real-pdf]
    manage.py seed_hr_docs_demo --all
    manage.py seed_hr_docs_demo --company <slug> --purge

Заводит полный набор кадровых документов всех семи типов (приказы, взыскания,
премии, поощрения, заявления на отпуск, командировки, графики отпусков) так,
чтобы на стенде сразу проверялись все сценарии доработок:

* **Файлы (`apps.files`)** — «Подписанный экземпляр» (`<префикс>_signed`, в т.ч.
  с заменой версии v1 → v2 в истории версий) и «Приложения» (`<префикс>_file`:
  заявления, служебные и докладные записки, смета, акт об отказе, авансовый отчёт).
* **Печать (`print.pdf`)** — утверждённые приказы с регистрационным номером и
  листом ознакомления, утверждённый документ без номера, черновики с красной
  пометкой «ПРОЕКТ — ДОКУМЕНТ НЕ УТВЕРЖДЁН», оклады в приказах (видны по праву
  «Зарплата и премия», а работнику в профиле — свой собственный), график
  отпусков с шапкой «УТВЕРЖДАЮ» и таблицей строк.
* **Ознакомление — сторона работника (`/myprofile`)** — у демо-сотрудников с
  учётными записями есть как ожидающие ознакомления документы (вверху списка),
  так и уже отмеченные; в графике отпусков работник видит только свои строки
  (у основного демо-работника их две — разделённый отпуск); по командировке
  отправлено напоминание в колокольчик со ссылкой `/myprofile?hr-doc=…`.
* **Ознакомление — сторона кадровика и ТК РК ст. 65 п. 5** — счётчики «N из M»
  в реестре, все три отметки кадровика («подпись на бумаге», «отказ от подписи»
  с номером акта, «копия заказным письмом» с трек-номером) и четыре случая
  взысканий:
    1) утверждено, но не зарегистрировано — подсказка зарегистрировать приказ;
    2) зарегистрировано сегодня — идёт срок 3 рабочих дня, без просрочки;
    3) зарегистрировано давно, работник нажал «Ознакомлен(а)» в системе, но
       бумажной отметки нет — горит «срок под роспись прошёл» (прочитал ≠ подписал);
    4) зарегистрировано давно, оформлен акт об отказе от подписи — срок закрыт.

* **Объекты и места работы (25.11, модуль «Объекты»)** — четыре объекта со
  статусами «действует», «приостановлен», «закрыт» (в т.ч. «Аккудук» в
  Кыргызстане), часть сотрудников на объектах, остальные — в ЦО (вкладки
  «ЦО / Объекты» реестра, численность в модуле); командировки с проекта на
  проект — человек с одного объекта едет на другой (одна идёт сейчас — в
  реестре вместо «Активен» стоит «В командировке до … · <объект>», одна
  утверждена на будущее, одна на согласовании); у основного демо-работника в
  анкете Т-2 строки «Образования» и «Трудовой деятельности» с вложенными
  файлами (диплом, сертификат, выписка из трудовой).

ТОЛЬКО ДЛЯ ЛОКАЛЬНОЙ БАЗЫ (`_assert_local`). Идемпотентна: список созданных ID
хранится в `OrgSettings` (`hr_docs.demo_seed`, объекты и анкета —
`hr_docs.demo_sites_seed`); повторный запуск ничего не дублирует и дозаводит
только недостающую часть, а `--purge` удаляет только созданные этой командой
документы, их файлы, отметки и регистрации, снимает объекты с сотрудников
(возвращает прежние) и убирает демо-строки анкеты, не трогая ручные записи
стенда. Сами объекты остаются в справочнике: на них могли завести задачи.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import os
from decimal import Decimal

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.access import interface as access
from apps.companies import interface as companies
from apps.core.services import ServiceDisabled
from apps.files import interface as files
from apps.hr import approval_hooks
from apps.hr.models import (
    AckMethod,
    AwardKind,
    BonusKind,
    BusinessTrip,
    DocAcknowledgement,
    DocRegistration,
    Employee,
    EmployeeStatus,
    LeaveKind,
    OrgSettings,
    PersonnelHistory,
    PersonnelOrderKind,
    Position,
    ReprimandSeverity,
    VacationSchedule,
)
from apps.hr.services import absences
from apps.hr.services import acknowledgements as acks
from apps.hr.services import employee_groups_service as groups_svc
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import hr_documents_service as docs
from apps.tasks import interface as tasks
from apps.users import interface as users
from htqweb.tenancy.db import use_company

SEED_SETTING_KEY = "hr_docs.demo_seed"
EXTRAS_SETTING_KEY = "hr_docs.demo_sites_seed"

#: Объекты демо (модуль «Объекты»): разные статусы и страны.
DEMO_SITES = (
    {"name": "Аккудук", "code": "AKK-01", "region": "Кыргызстан",
     "address": "Таласская обл., Кара-Бууринский р-н, площадка ПС 220 кВ",
     "description": "Строительство подстанции 220 кВ и ВЛ для рудника; вахта 15/15.",
     "status": "active"},
    {"name": "Экибастузская ГРЭС-2", "code": "EGRES-2", "region": "Павлодарская обл.",
     "address": "г. Экибастуз, промзона ГРЭС-2",
     "description": "Реконструкция ОРУ 500 кВ, монтаж оборудования.", "status": "active"},
    {"name": "ПС 500 кВ «Шымкент»", "code": "SHM-500", "region": "Туркестанская обл.",
     "address": "Сайрамский р-н, площадка ПС 500 кВ",
     "description": "Работы приостановлены до поставки трансформаторов.",
     "status": "suspended"},
    {"name": "Карагандинская ТЭЦ-3", "code": "KTEC-3", "region": "Карагандинская обл.",
     "address": "г. Караганда, ТЭЦ-3",
     "description": "Объект сдан заказчику в 2025 году.", "status": "closed"},
)
#: Состояния демо-командировок с проекта на проект — для отчёта команды.
TRIP_STATES = {"now": "идёт", "planned": "утверждена", "pending": "на согласовании"}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "db", "::1", ""}
ALL_CTX = docs.Ctx(department_id=None, sees_salary=True, edits_salary=True)

#: Минимальный валидный PDF (фолбэк для тестовой среды и хостов без Pango).
DEMO_PDF = (
    b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
    b"2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n"
    b"trailer\n<< /Root 1 0 R >>\n%%EOF\n"
)


def _use_fast_pdf(force_real: bool) -> bool:
    if force_real:
        return False
    return os.environ.get("DJANGO_SETTINGS_MODULE", "") == "htqweb.settings.test"


def _html_to_pdf(markup: str, *, fast: bool) -> bytes:
    if fast:
        return DEMO_PDF
    try:
        from weasyprint import HTML

        return HTML(string=markup).write_pdf()
    except (ImportError, OSError):
        return DEMO_PDF


def _attachment_pdf(title: str, lines: list[str], *, sign: str = "",
                    on: dt.date | None = None, fast: bool = False) -> bytes:
    """Читаемый одностраничный PDF-файл приложения для живого стенда."""
    if fast:
        return DEMO_PDF
    body = "".join(f"<p>{html.escape(line)}</p>" for line in lines)
    date_str = on.strftime("%d.%m.%Y") if on else ""
    footer = (
        f"<div class='foot'><span>{html.escape(date_str)}</span>"
        f"<span>{html.escape(sign)}</span></div>"
        if (date_str or sign) else ""
    )
    markup = (
        "<!DOCTYPE html><html lang='ru'><head><meta charset='utf-8'><style>"
        "@page { size: A4; margin: 22mm 20mm; }"
        "body { font-family: 'DejaVu Sans', sans-serif; font-size: 11.5px;"
        " color: #111; line-height: 1.5; }"
        "h1 { font-size: 14px; text-align: center; margin: 0 0 14px; }"
        "p { margin: 0 0 8px; }"
        ".foot { margin-top: 28px; display: flex; justify-content: space-between;"
        " border-top: 1px solid #bbb; padding-top: 8px; font-size: 10.5px; }"
        "</style></head><body>"
        f"<h1>{html.escape(title)}</h1>{body}{footer}</body></html>"
    )
    return _html_to_pdf(markup, fast=False)


def _signed_copy_pdf(spec: docs.DocSpec, obj, *, note: str = "Подписанный экземпляр · М.П.",
                     fast: bool = False) -> bytes:
    """Скан подписанного экземпляра на основе настоящей печатной формы."""
    if fast:
        return DEMO_PDF
    fresh = docs.get(spec, obj.pk, ALL_CTX)
    marks = acks.sheet_marks(spec, fresh)
    rendered = printing.render_html(spec, fresh, ALL_CTX, marks=marks)
    stamp = (
        "<div style='margin-top:14px;padding:6px 10px;border:1.5px solid #1e40af;"
        "color:#1e40af;font-size:10px;display:inline-block;font-weight:700;'>"
        f"{html.escape(note)}</div></body>"
    )
    return _html_to_pdf(rendered.replace("</body>", stamp), fast=False)


def _fio(emp: Employee) -> str:
    return " ".join(p for p in (emp.last_name, emp.first_name, emp.middle_name) if p)


class Command(BaseCommand):
    help = (
        "Наполняет компанию демо-данными кадровых документов (файлы, печать, "
        "ознакомление, сроки ТК РК ст. 65 п. 5). Идемпотентно. Только для локальной БД."
    )

    def add_arguments(self, parser) -> None:
        parser.add_argument("--company", default=None, help="slug компании")
        parser.add_argument("--all", action="store_true",
                            help="выполнить для всех активных компаний со штатом")
        parser.add_argument("--purge", action="store_true",
                            help="удалить демо-документы этой команды и выйти")
        parser.add_argument("--actor", type=int, default=None,
                            help="user_id кадровика (по умолчанию выбирается по ролям компании)")
        parser.add_argument("--real-pdf", action="store_true",
                            help="рендерить PDF через WeasyPrint даже в тестовом окружении")
        parser.add_argument("--force-remote", action="store_true",
                            help="снять защиту от неместной БД (не используйте)")

    def _assert_local(self, force: bool, host: str | None = None) -> None:
        if host is None:
            host = str(settings.DATABASES["default"].get("HOST", ""))
        if host in LOCAL_HOSTS or force:
            return
        raise CommandError(
            f"DB_HOST={host!r} не похож на локальную БД. Команда создаёт демо-документы "
            f"и предназначена только для локальной среды. Если это осознанно — --force-remote."
        )

    def _target_slugs(self, options) -> list[str]:
        if options["company"] and options["all"]:
            raise CommandError("Укажите либо --company <slug>, либо --all, но не оба сразу.")
        if options["company"]:
            slug = options["company"]
            if companies.get_company(slug) is None:
                raise CommandError(f"Компания {slug!r} не найдена в реестре.")
            return [slug]
        if options["all"]:
            slugs = companies.active_company_slugs()
            if not slugs:
                raise CommandError("В реестре нет активных компаний.")
            return list(slugs)
        raise CommandError("Укажите --company <slug> или --all.")

    def handle(self, *args, **options) -> None:
        self._assert_local(options["force_remote"])
        fast = _use_fast_pdf(options["real_pdf"])
        slugs = self._target_slugs(options)

        for slug in slugs:
            with use_company(slug):
                if options["purge"]:
                    with transaction.atomic():
                        removed = self._purge(actor_id=options["actor"])
                        extras = self._purge_extras(actor_id=options["actor"])
                    self.stdout.write(f"[{slug}] удалено демо-документов: {removed}")
                    if extras:
                        self.stdout.write(f"[{slug}] объекты и анкета: {extras}")
                    continue

                employees = self._pick_employees()
                if len(employees) < 2:
                    if options["all"]:
                        self.stdout.write(
                            f"[{slug}] пропущено — меньше двух активных сотрудников ({len(employees)})."
                        )
                        continue
                    raise CommandError(
                        f"В компании {slug!r} нужно минимум 2 активных сотрудника "
                        f"(сейчас {len(employees)}). Сначала: manage.py seed_hr_demo --company {slug}"
                    )

                actor_id = options["actor"] or self._pick_actor(slug, employees)
                existing = self._read_state()
                if existing and self._any_alive(existing):
                    self.stdout.write(
                        f"[{slug}] демо-данные кадровых документов уже есть. "
                        f"Пересоздать — --purge и запуск заново."
                    )
                else:
                    with transaction.atomic():
                        summary = self._seed_company(slug, employees, actor_id=actor_id,
                                                     fast=fast)
                    self._print_summary(slug, summary)

                # Объекты, места работы, командировка и анкета Т-2 (25.11) —
                # своим состоянием: дозаводятся и там, где документы уже были.
                extras_state = self._read_extras()
                if extras_state is not None:
                    done = True
                    if extras_state.get("site_trips") != 2:
                        done = False
                        with transaction.atomic():
                            added = self._seed_site_trips(employees, extras_state,
                                                          actor_id=actor_id, fast=fast)
                        self.stdout.write(f"[{slug}] командировки с проекта на проект: {added}.")
                    if "site_projects" not in extras_state:
                        done = False
                        with transaction.atomic():
                            linked = self._seed_site_projects(extras_state, actor_id=actor_id)
                        self.stdout.write(f"[{slug}] объекты ↔ «Проекты»: {linked}.")
                    if "director_leave" not in extras_state:
                        done = False
                        with transaction.atomic():
                            leave = self._seed_director_leave(extras_state, actor_id=actor_id)
                        self.stdout.write(f"[{slug}] отпуск держателя должности из маршрутов: {leave}.")
                    if done:
                        self.stdout.write(f"[{slug}] объекты и анкета Т-2 уже заведены.")
                    continue
                with transaction.atomic():
                    extras = self._seed_extras(employees, actor_id=actor_id, fast=fast)
                self.stdout.write(
                    f"[{slug}] объекты: {', '.join(extras['sites'])}; на объектах — "
                    f"{extras['assigned']} чел.; командировки с проекта на проект — {extras['trip']}; "
                    f"анкета Т-2 с вложениями — {extras['anketa']}."
                )

        self.stdout.write(self.style.SUCCESS("Готово."))

    # ── состояние и очистка ─────────────────────────────────────────────────

    @staticmethod
    def _read_state() -> dict[str, list[int]] | None:
        row = OrgSettings.objects.filter(key=SEED_SETTING_KEY).first()
        if row is None or not row.description:
            return None
        try:
            parsed = json.loads(row.description)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None

    @staticmethod
    def _write_state(created: dict[str, list[int]]) -> None:
        total = sum(len(ids) for ids in created.values())
        OrgSettings.objects.update_or_create(
            key=SEED_SETTING_KEY,
            defaults={"value": str(total), "description": json.dumps(created)},
        )

    @staticmethod
    def _any_alive(state: dict[str, list[int]]) -> bool:
        for key, ids in state.items():
            spec = docs.SPECS.get(key)
            if spec and ids and spec.model.objects.filter(pk__in=ids).exists():
                return True
        return False

    def _purge(self, *, actor_id: int | None) -> int:
        state = self._read_state()
        if not state:
            OrgSettings.objects.filter(key=SEED_SETTING_KEY).delete()
            return 0
        removed = self._purge_docs(state, actor_id=actor_id)
        OrgSettings.objects.filter(key=SEED_SETTING_KEY).delete()
        return removed

    @staticmethod
    def _purge_docs(state: dict[str, list[int]], *, actor_id: int | None) -> int:
        """Удалить документы из ``state`` с их отметками, регистрациями и файлами."""
        removed = 0
        for key, raw_ids in state.items():
            spec = docs.SPECS.get(key)
            if spec is None or not raw_ids:
                continue
            ids = list(spec.model.objects.filter(pk__in=raw_ids).values_list("pk", flat=True))
            if not ids:
                continue
            DocAcknowledgement.objects.filter(doc=key, object_id__in=ids).delete()
            DocRegistration.objects.filter(doc=key, object_id__in=ids).delete()
            if key == "orders":
                PersonnelHistory.objects.filter(source_order_id__in=ids).delete()
            if spec.subject_type is not None:
                # Переводим в draft до вызова owner_deleted, чтобы физически убрать
                # демо-файлы согласуемых документов.
                spec.model.objects.filter(pk__in=ids).update(approval_state="draft")
            owner = docs.files_owner(spec)
            for obj_id in ids:
                try:
                    files.owner_deleted(owner, obj_id, actor_id=actor_id)
                except ServiceDisabled:
                    pass
            spec.model.objects.filter(pk__in=ids).delete()
            removed += len(ids)
        return removed

    # ── объекты, места работы, командировка, анкета Т-2 (25.11) ────────────

    @staticmethod
    def _read_extras() -> dict | None:
        row = OrgSettings.objects.filter(key=EXTRAS_SETTING_KEY).first()
        if row is None or not row.description:
            return None
        try:
            parsed = json.loads(row.description)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None

    @staticmethod
    def _write_extras(state: dict) -> None:
        OrgSettings.objects.update_or_create(
            key=EXTRAS_SETTING_KEY,
            defaults={"value": "1", "description": json.dumps(state, ensure_ascii=False)},
        )

    @staticmethod
    def _ensure_site(spec: dict) -> tuple[int, bool]:
        """Объект демо: заводит или берёт уже существующий с тем же названием."""
        try:
            return tasks.create_site(**spec)["id"], True
        except tasks.SiteNameTaken as exc:
            return exc.site["id"], False
        except tasks.SiteCodeTaken:
            return tasks.create_site(**{**spec, "code": None})["id"], True

    def _seed_extras(self, emps: list[Employee], *, actor_id: int, fast: bool) -> dict:
        today = timezone.localdate()
        d = lambda delta: today + dt.timedelta(days=delta)  # noqa: E731
        n = len(emps)
        e_worker, e2 = emps[1 % n], emps[2 % n]

        # 1. Объекты: разные статусы — модуль «Объекты» показывает численность.
        site_ids: list[int] = []
        created_sites: list[int] = []
        for spec in DEMO_SITES:
            site_id, made = self._ensure_site(spec)
            site_ids.append(site_id)
            if made:
                created_sites.append(site_id)
        akk, egres, shm, _closed = site_ids

        # 2. Места работы: часть людей — на объектах, остальные — в ЦО. Основной
        #    демо-работник и сотрудник в командировке остаются в ЦО.
        plan = {3: akk, 4: akk, 5: egres, 6: egres, 7: shm, 8: akk}
        previous: dict[str, int | None] = {}
        for index, site_id in plan.items():
            if index >= n:
                continue
            emp = emps[index]
            if emp.pk in (e_worker.pk, e2.pk) or str(emp.pk) in previous:
                continue
            previous[str(emp.pk)] = emp.site_id
            Employee.objects.filter(pk=emp.pk).update(site_id=site_id)

        # 3. Анкета Т-2 основного работника: записи с вложениями (24.11).
        anketa = self._seed_anketa(e_worker, actor_id=actor_id, fast=fast)

        state = {
            "created_sites": created_sites,
            "previous_sites": previous,
            "trip": {"business-trips": []},
            "anketa": anketa,
        }
        # 4. Командировки с проекта на проект (люди объектов едут на другие объекты).
        trips = self._seed_site_trips(emps, state, actor_id=actor_id, fast=fast)
        # 5. Объекты ↔ «Проекты» (26.11), если «Проекты» в компании есть.
        self._seed_site_projects(state, actor_id=actor_id)
        # 6. Отпуск того, через кого идут согласования, — блок «Временный
        #    исполнитель» (26.11).
        self._seed_director_leave(state, actor_id=actor_id)
        names = [spec["name"] for spec in DEMO_SITES]
        return {"sites": names, "assigned": len(previous), "trip": trips or "—",
                "anketa": _fio(e_worker)}

    def _seed_site_projects(self, state: dict, *, actor_id: int | None) -> str:
        """Демо-объекты — площадки «Проектов» (26.11): Аккудук и Шымкент — первого
        действующего «Проекта» компании, Экибастуз — второго (или того же).
        Связь — доской задач проекта (``tasks.interface.set_site_projects``,
        доска заводится сама). В состояние пишется только добавленное — откат
        снимает лишь свои связи. «Проектов» нет (не было ``seed_bpp_demo``) —
        шаг отмечается пустым и не повторяется."""
        from apps.core.services import ServiceDisabled
        from apps.project import interface as project
        from htqweb.fallback import fallback

        try:
            rows = [row for row in project.search_projects("", user_id=actor_id or 0,
                                                           only_member=False, limit=50)
                    if row["status"] == "active"]
        except ServiceDisabled as exc:
            rows = fallback("hr.seed_hr_docs_demo.projects_off", [],
                            reason="«Проекты» выключены — объекты не связываются",
                            expected=True, exc=exc)
        rows.sort(key=lambda row: row["code"])
        added: dict[str, list[str]] = {}
        if rows:
            first, second = rows[0], rows[1] if len(rows) > 1 else rows[0]
            plan = [(DEMO_SITES[0], first), (DEMO_SITES[1], second), (DEMO_SITES[2], first)]
            for spec, row in plan:
                site_id, _made = self._ensure_site(spec)
                current = [p["project_ref"] for p in tasks.site_projects([site_id]).get(site_id, [])
                           if p["project_ref"]]
                if row["id"] in current:
                    continue
                tasks.set_site_projects(site_id, current + [row["id"]])
                added.setdefault(str(site_id), []).append(row["id"])
        state["site_projects"] = added
        self._write_extras(state)
        if not rows:
            return "«Проектов» нет — сначала seed_bpp_demo"
        return ", ".join(f"{spec['name']} → {row['code']}" for spec, row in plan)

    def _seed_director_leave(self, state: dict, *, actor_id: int | None) -> str:
        """Утверждённый отпуск держателя должности, через которую идут
        согласования (26.11): карточка отпуска показывает блок «Временный
        исполнитель» с незакрытыми днями. Финансовый директор — если он есть
        в маршрутах, иначе первая такая должность с работающим держателем.
        Маршрутов нет (не было ``bpp_configure_routes``) — шаг пустой."""
        from apps.core.services import ServiceDisabled
        from apps.hr.models import LeaveKind, Position
        from apps.signoff import interface as signoff
        from htqweb.fallback import fallback

        def holder(position):
            return (Employee.objects.filter(position=position, is_deleted=False,
                                            status=EmployeeStatus.ACTIVE)
                    .exclude(user_id=None).order_by("id").first())

        try:
            in_routes = [p for p in Position.objects.filter(is_active=True).order_by("weight", "id")
                         if signoff.routes_with_position(p.pk) and holder(p) is not None]
        except ServiceDisabled as exc:
            in_routes = fallback("hr.seed_hr_docs_demo.signoff_off", [],
                                 reason="согласования выключены — отпуск директора не заводится",
                                 expected=True, exc=exc)
        state["director_leave"] = {"leave-requests": []}
        if not in_routes:
            self._write_extras(state)
            return "маршрутов согласования нет — сначала bpp_configure_routes"
        position = next((p for p in in_routes if "финансов" in p.title.lower()), in_routes[0])
        person = holder(position)
        today = timezone.localdate()
        leave = self._create_doc("leave-requests", {
            "employee_id": person.pk, "kind": LeaveKind.ANNUAL,
            "date_from": today + dt.timedelta(days=10), "date_to": today + dt.timedelta(days=23),
            "basis": f"График отпусков, заявление {_fio(person)}",
            "comment": "Демо: через должность идут согласования — нужен временный исполнитель",
        }, state["director_leave"], approve=True, reg_date=today, actor_id=actor_id or 0)
        self._write_extras(state)
        return f"{_fio(person)} ({position.title}), заявление № {leave.pk}"

    def _seed_site_trips(self, emps: list[Employee], state: dict, *, actor_id: int,
                         fast: bool) -> str:
        """Командировки с проекта на проект (решение руководства 25.11): люди,
        работающие на объектах, едут на ДРУГОЙ объект — одна идёт сейчас,
        одна утверждена на будущее, одна на согласовании. Прежний демо-набор
        (сотрудники ЦО на объекты, ``site_trips`` версии 1) удаляется.
        Пишет командировки в ``state`` и сохраняет его."""
        today = timezone.localdate()
        d = lambda delta: today + dt.timedelta(days=delta)  # noqa: E731
        trip_state = state.setdefault("trip", {})
        if trip_state.get("business-trips"):
            self._purge_docs({"business-trips": trip_state["business-trips"]}, actor_id=actor_id)
        trip_ids: list[int] = []
        trip_state["business-trips"] = trip_ids

        ids = {card["name"]: card["id"] for card in tasks.site_cards()}
        active = [ids[spec["name"]] for spec in DEMO_SITES if spec["status"] == "active"]
        labels = {ids[spec["name"]]: spec["name"] for spec in DEMO_SITES}
        on_sites = list(Employee.objects.filter(pk__in=[e.pk for e in emps], site_id__in=active)
                        .select_related("position", "department").order_by("pk"))
        made: list[str] = []
        plan = (
            # (смещение начала, конца, состояние, цель, основание)
            (-2, 6, "now", "Усиление бригады на монтаже оборудования",
             "Служебная записка руководителя проекта"),
            (7, 14, "planned", "Пусконаладка и приёмка оборудования",
             "Служебная записка технического директора"),
            (20, 26, "pending", "Обмен опытом: монтаж ОРУ на соседнем проекте",
             "Служебная записка руководителя проекта"),
        )
        # Идущую командировку — тому, кто сейчас не в отпуске и не в другой
        # командировке: иначе у человека два отсутствия в одни даты.
        busy = set(absences.current([p.pk for p in on_sites], today))
        order = ([p for p in on_sites if p.pk not in busy]
                 + [p for p in on_sites if p.pk in busy])
        for index, (start, end, kind, purpose, basis) in enumerate(plan):
            if not order:
                break
            person = order[index % len(order)]
            if kind == "now" and person.pk in busy:
                continue
            target = next(site for site in active if site != person.site_id)
            trip = self._create_doc("business-trips", {
                "employee_id": person.pk, "site_id": target, "purpose": purpose,
                "date_from": d(start), "date_to": d(end),
                "estimated_cost": Decimal("320000.00"), "basis": basis,
            }, {}, approve=kind != "pending",
                reg_date={"now": d(start - 1), "planned": today, "pending": None}[kind],
                actor_id=actor_id)
            trip_ids.append(trip.pk)
            if kind == "pending":
                BusinessTrip.objects.filter(pk=trip.pk).update(approval_state="pending")
            if kind == "now":
                self._mark_hr("business-trips", trip.pk, person, method=AckMethod.PAPER,
                              on=d(start - 1), note="Подпись до выезда", actor_id=actor_id)
                self._attach_signed("business-trips", trip,
                                    "Приказ_о_командировке_с_объекта_на_объект.pdf",
                                    actor_id=actor_id, fast=fast)
                self._attach_extra(
                    "business-trips", trip, "Служебное_задание.pdf", "Служебное задание",
                    [f"Направить {_fio(person)} с объекта «{labels[person.site_id]}» на объект "
                     f"«{labels[target]}» с {d(start):%d.%m.%Y} по {d(end):%d.%m.%Y}: {purpose.lower()}."],
                    actor_id=actor_id, fast=fast, sign="Руководитель проекта", on=d(start - 2),
                )
            made.append(f"{_fio(person)}: {labels[person.site_id]} → {labels[target]} "
                        f"({TRIP_STATES[kind]})")
        state["site_trips"] = 2
        self._write_extras(state)
        return "; ".join(made)

    @staticmethod
    def _seed_anketa(emp: Employee, *, actor_id: int, fast: bool) -> dict:
        """Строки «Образования» и «Трудовой деятельности» с файлами личного дела."""

        def attach(file_type: str, filename: str, title: str, lines: list[str]) -> str:
            version = files.attach_bytes(
                "hr.employee", emp.pk, file_type=file_type,
                data=_attachment_pdf(title, lines, fast=fast), filename=filename,
                mime="application/pdf", actor_id=actor_id)
            return version["document_id"]

        diploma = attach("pf_education", "Диплом_бакалавра.pdf", "Диплом бакалавра",
                         [f"{_fio(emp)} окончил(а) Казахский национальный технический "
                          "университет по специальности «Электроэнергетика», 2016 г.",
                          "Серия ЖБ-Б № 1184532"])
        certificate = attach("pf_education", "Сертификат_PMP.pdf", "Сертификат",
                             [f"{_fio(emp)} — курс «Управление проектами в строительстве», 72 ч."])
        work_record = attach("pf_work_record", "Выписка_из_трудовой_книжки.pdf",
                             "Выписка из трудовой книжки",
                             ["ТОО «Энергомонтаж»: инженер ПТО, 2016–2020.",
                              "ТОО «KEGOC Сервис»: ведущий инженер, 2020–2024."])
        rows = {
            "education": [
                {"kind": "Высшее", "institution": "Казахский национальный технический университет",
                 "degree": "Бакалавр", "field": "Электроэнергетика",
                 "qualification": "Инженер-электрик", "document": "Диплом ЖБ-Б № 1184532",
                 "year_from": 2012, "year_to": 2016, "files": [diploma]},
                {"kind": "Повышение квалификации", "institution": "Учебный центр «Astana PM»",
                 "degree": "", "field": "Управление проектами",
                 "qualification": "", "document": "Сертификат № 2207",
                 "year_from": 2023, "year_to": 2023, "files": [certificate]},
            ],
            "experience": [
                {"org": "ТОО «Энергомонтаж»", "position": "Инженер ПТО",
                 "date_from": "2016-08-01", "date_to": "2020-06-30",
                 "note": "Перевод в другую организацию", "files": [work_record]},
                {"org": "ТОО «KEGOC Сервис»", "position": "Ведущий инженер",
                 "date_from": "2020-07-01", "date_to": "2024-12-31",
                 "note": "По собственному желанию", "files": []},
            ],
        }
        current = groups_svc.read(emp.pk)
        saved = groups_svc.replace(emp.pk, {
            "education": current["education"] + rows["education"],
            "experience": current["experience"] + rows["experience"],
        })
        known = {r["id"] for r in current["education"] + current["experience"]}
        row_ids = [r["id"] for r in saved["education"] + saved["experience"]
                   if r["id"] not in known]
        return {"employee_id": emp.pk, "row_ids": row_ids,
                "documents": [diploma, certificate, work_record]}

    def _purge_extras(self, *, actor_id: int | None) -> str:
        state = self._read_extras()
        if state is None:
            return ""
        restored = 0
        for emp_id, prev in (state.get("previous_sites") or {}).items():
            restored += Employee.objects.filter(pk=int(emp_id)).update(site_id=prev)
        trips = self._purge_docs(state.get("trip") or {}, actor_id=actor_id)
        leaves = self._purge_docs(state.get("director_leave") or {}, actor_id=actor_id)
        # Свои связи «объект ↔ проект» (26.11); доски задач остаются.
        for site_id, refs in (state.get("site_projects") or {}).items():
            current = [p["project_ref"] for p in tasks.site_projects([int(site_id)]).get(int(site_id), [])
                       if p["project_ref"]]
            tasks.set_site_projects(int(site_id), [ref for ref in current if ref not in refs])
        anketa = state.get("anketa") or {}
        emp_id = anketa.get("employee_id")
        if emp_id is not None:
            row_ids = set(anketa.get("row_ids") or [])
            current = groups_svc.read(emp_id)
            groups_svc.replace(emp_id, {
                key: [r for r in current[key] if r.get("id") not in row_ids]
                for key in ("education", "experience")
            })
            for document_id in anketa.get("documents") or []:
                try:
                    files.remove_document("hr.employee", emp_id, document_id, actor_id=actor_id)
                except files.FilesError:  # документа нет (удалён руками) — чистить нечего
                    pass
        OrgSettings.objects.filter(key=EXTRAS_SETTING_KEY).delete()
        leave_note = f", отпуск директора удалён — {leaves}" if leaves else ""
        return (f"места работы возвращены — {restored}, командировок удалено — {trips}{leave_note}, "
                f"демо-строки анкеты убраны; объекты оставлены в справочнике")

    # ── подбор людей и справочников ─────────────────────────────────────────

    @staticmethod
    def _pick_employees() -> list[Employee]:
        """Действующие несистемные сотрудники: сначала специалисты с учёткой."""
        qs = (
            Employee.objects.filter(is_deleted=False, status=EmployeeStatus.ACTIVE)
            .exclude(position__is_system=True)
            .select_related("position", "department")
        )
        rows = list(qs)
        if len(rows) < 2:
            rows = list(
                Employee.objects.filter(is_deleted=False)
                .select_related("position", "department")
            )
        rows.sort(
            key=lambda e: (
                e.user_id is None,
                bool(e.position_id and e.position.is_manager),
                -(e.position.weight if e.position_id else 0),
                e.pk,
            )
        )
        return rows

    @staticmethod
    def _pick_actor(slug: str, employees: list[Employee]) -> int:
        """Кадровик компании (предпочтительно менеджер по кадрам, иначе hr-lead/senior)."""
        hr_emp = next(
            (e for e in employees if e.user_id and "кадр" in (e.position.title or "").lower()),
            None,
        )
        if hr_emp and hr_emp.user_id:
            return hr_emp.user_id
        for flag in ("edit", "delete"):
            try:
                holders = access.holders_of("hr.orders", flag, slug)
            except ServiceDisabled:
                holders = []
            if holders:
                return min(holders)
        with_account = next((e.user_id for e in employees if e.user_id), None)
        return with_account or 1

    @staticmethod
    def _transfer_target(emp: Employee) -> tuple[Position, int]:
        """Другая активная должность компании, чтобы в ApplyBlock был виден реальный дифф."""
        other = (
            Position.objects.filter(is_active=True, is_system=False)
            .exclude(pk=emp.position_id)
            .select_related("department")
            .order_by("-weight", "id")
            .first()
        )
        pos = other or emp.position
        return pos, pos.department_id

    @staticmethod
    def _free_schedule_years(today: dt.date, count: int = 2) -> list[int]:
        taken = set(VacationSchedule.objects.values_list("year", flat=True))
        years: list[int] = []
        candidate = today.year
        while len(years) < count:
            if candidate not in taken:
                years.append(candidate)
                taken.add(candidate)
            candidate += 1
        return years

    # ── операции создания ───────────────────────────────────────────────────

    def _create_doc(self, key: str, data: dict, created: dict[str, list[int]], *,
                    approve: bool = False, reg_date: dt.date | None = None,
                    actor_id: int):
        spec = docs.SPECS[key]
        obj = docs.create(spec, data, ALL_CTX)
        created.setdefault(key, []).append(obj.pk)
        if approve and spec.subject_type is not None:
            spec.model.objects.filter(pk=obj.pk).update(approval_state="approved")
            if key == "orders":
                approval_hooks._personnel_order_on_approved(obj.pk)
            obj = docs.get(spec, obj.pk, ALL_CTX)
        if reg_date is not None:
            obj = docs.register_doc(
                spec, obj.pk, ALL_CTX, user_id=actor_id, reg_date=reg_date, may_override=True,
            )
        return obj

    @staticmethod
    def _attach_signed(key: str, obj, filename: str, *, actor_id: int, fast: bool,
                       note: str = "Подписанный экземпляр · М.П.") -> dict:
        spec = docs.SPECS[key]
        owner = docs.files_owner(spec)
        prefix = docs.FILE_PREFIX[key]
        payload = _signed_copy_pdf(spec, obj, note=note, fast=fast)
        return files.attach_bytes(
            owner, obj.pk, file_type=f"{prefix}_signed", data=payload,
            filename=filename, mime="application/pdf", actor_id=actor_id,
        )

    @staticmethod
    def _replace_signed(key: str, obj, prev: dict, filename: str, *, actor_id: int,
                        fast: bool, note: str) -> dict:
        spec = docs.SPECS[key]
        owner = docs.files_owner(spec)
        payload = _signed_copy_pdf(spec, obj, note=note, fast=fast)
        return files.replace_bytes(
            owner, obj.pk, prev["document_id"], base_file_id=prev["id"], data=payload,
            filename=filename, mime="application/pdf", actor_id=actor_id,
        )

    @staticmethod
    def _attach_extra(key: str, obj, filename: str, title: str, lines: list[str], *,
                      actor_id: int, fast: bool, sign: str = "",
                      on: dt.date | None = None) -> dict:
        spec = docs.SPECS[key]
        owner = docs.files_owner(spec)
        prefix = docs.FILE_PREFIX[key]
        payload = _attachment_pdf(title, lines, sign=sign, on=on, fast=fast)
        return files.attach_bytes(
            owner, obj.pk, file_type=f"{prefix}_file", data=payload,
            filename=filename, mime="application/pdf", actor_id=actor_id,
        )

    @staticmethod
    def _mark_electronic(key: str, obj, emp: Employee, *, on: dt.date) -> None:
        spec = docs.SPECS[key]
        acks.acknowledge(spec, obj, emp, user_id=emp.user_id)
        if on != timezone.localdate():
            DocAcknowledgement.objects.filter(
                doc=key, object_id=obj.pk, employee=emp, method=AckMethod.ELECTRONIC,
            ).update(on=on)

    @staticmethod
    def _mark_hr(key: str, obj_id: int, emp: Employee, *, method: str, on: dt.date,
                 note: str = "", actor_id: int) -> None:
        spec = docs.SPECS[key]
        acks.set_mark(
            spec, obj_id, ALL_CTX, employee_id=emp.pk, method=method,
            on=on, note=note, user_id=actor_id,
        )

    # ── сценарии компании ───────────────────────────────────────────────────

    def _seed_company(self, slug: str, emps: list[Employee], *, actor_id: int,
                      fast: bool) -> dict:
        today = timezone.localdate()
        d = lambda delta: today + dt.timedelta(days=delta)  # noqa: E731
        n = len(emps)
        e0 = emps[0]
        e_worker = emps[1 % n]      # основной работник для проверки /myprofile
        e2 = emps[2 % n]
        e3 = emps[3 % n]
        e4 = emps[4 % n]
        e5 = emps[5 % n]

        created: dict[str, list[int]] = {}
        files_count = 0

        # ── 1. КАДРОВЫЕ ПРИКАЗЫ (orders, журнал «к») ────────────────────────
        pos2, dept2 = self._transfer_target(e2)
        order_v2 = self._create_doc("orders", {
            "kind": PersonnelOrderKind.TRANSFER,
            "employee_id": e2.pk,
            "position_id": pos2.pk,
            "department_id": dept2,
            "effective_date": d(5),
            "salary": Decimal("650000.00"),
            "basis": f"Заявление {_fio(e2)}, представление руководителя подразделения",
            "comment": "Подписанный экземпляр с двумя версиями (v1 → v2) и подпись на бумаге",
        }, created, approve=True, reg_date=d(-2), actor_id=actor_id)
        self._mark_hr("orders", order_v2.pk, e2, method=AckMethod.PAPER, on=d(-1),
                      note="Подписан лично в отделе кадров", actor_id=actor_id)
        v1 = self._attach_signed(
            "orders", order_v2, "Приказ_о_переводе_скан_v1.pdf",
            actor_id=actor_id, fast=fast, note="Версия 1 (до уточнения даты вступления)",
        )
        self._replace_signed(
            "orders", order_v2, v1, "Приказ_о_переводе_подписанный_v2.pdf",
            actor_id=actor_id, fast=fast, note="Версия 2 · Подписан руководителем · М.П.",
        )
        self._attach_extra(
            "orders", order_v2, "Заявление_о_переводе.pdf", "Заявление о переводе",
            [f"Прошу перевести меня на должность «{pos2.title}» с {d(5):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, sign=_fio(e2), on=d(-3),
        )
        self._attach_extra(
            "orders", order_v2, "Представление_руководителя.pdf",
            "Представление о переводе работника",
            [f"Ходатайствую о переводе сотрудника {_fio(e2)} на должность «{pos2.title}»."],
            actor_id=actor_id, fast=fast, sign="Руководитель подразделения", on=d(-3),
        )
        files_count += 3

        pos_w, dept_w = self._transfer_target(e_worker)
        order_pending = self._create_doc("orders", {
            "kind": PersonnelOrderKind.TRANSFER,
            "employee_id": e_worker.pk,
            "position_id": pos_w.pk,
            "department_id": dept_w,
            "effective_date": d(10),
            "salary": Decimal("540000.00"),
            "basis": f"Производственная необходимость, письменное согласие {_fio(e_worker)}",
            "comment": "Ждёт ознакомления работника в профиле",
        }, created, approve=True, reg_date=d(-1), actor_id=actor_id)
        self._attach_signed("orders", order_pending, "Приказ_о_переводе_подписанный.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "orders", order_pending, "Согласие_работника.pdf",
            "Согласие на перевод",
            [f"Я, {_fio(e_worker)}, согласен(на) с переводом на должность «{pos_w.title}»."],
            actor_id=actor_id, fast=fast, sign=_fio(e_worker), on=d(-2),
        )
        files_count += 2

        # Приказ о приёме кандидата, у которого ещё нет карточки (ТК РК ст. 34 — без срока 3 дн.)
        order_candidate = self._create_doc("orders", {
            "kind": PersonnelOrderKind.HIRE,
            "employee_id": None,
            "candidate_name": "Жаксылыков Нурлан Серикович",
            "position_id": e0.position_id,
            "department_id": e0.department_id,
            "effective_date": d(7),
            "salary": Decimal("480000.00"),
            "basis": "Трудовой договор № 18-ТД, заявление Жаксылыкова Н.С.",
            "comment": "Приём кандидата без карточки сотрудника: лист ознакомления в PDF есть",
        }, created, approve=True, reg_date=today, actor_id=actor_id)
        self._attach_extra(
            "orders", order_candidate, "Заявление_о_приёме_Жаксылыков.pdf",
            "Заявление о приёме на работу",
            [f"Прошу принять меня на должность «{e0.position.title}» с {d(7):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, sign="Жаксылыков Н.С.", on=d(-1),
        )
        files_count += 1

        # Черновик приказа — печатается с пометкой «ПРОЕКТ — ДОКУМЕНТ НЕ УТВЕРЖДЁН»
        pos3, dept3 = self._transfer_target(e3)
        order_draft = self._create_doc("orders", {
            "kind": PersonnelOrderKind.TRANSFER,
            "employee_id": e3.pk,
            "position_id": pos3.pk,
            "department_id": dept3,
            "effective_date": d(15),
            "salary": Decimal("620000.00"),
            "basis": "Служебная записка руководителя дирекции",
            "comment": "Черновик приказа для проверки печати с пометкой ПРОЕКТ",
        }, created, approve=False, reg_date=None, actor_id=actor_id)
        self._attach_extra(
            "orders", order_draft, "Служебная_записка_проект.pdf",
            "Служебная записка (проект перевода)",
            [f"Прошу рассмотреть перевод сотрудника {_fio(e3)} с {d(15):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, on=today,
        )
        files_count += 1

        # ── 2. ВЗЫСКАНИЯ (reprimands, журнал «в», ТК РК ст. 65 п. 5) ────────
        # 2.1 Утверждено, но НЕ зарегистрировано → подсказка зарегистрировать для счёта 3 р.д.
        rep_unreg = self._create_doc("reprimands", {
            "employee_id": e_worker.pk,
            "severity": ReprimandSeverity.REMARK,
            "event_date": d(-2),
            "reason": "Несвоевременное предоставление еженедельного отчёта по участку работ",
            "basis": "Докладная записка руководителя подразделения, объяснительная работника",
        }, created, approve=True, reg_date=None, actor_id=actor_id)
        self._attach_extra(
            "reprimands", rep_unreg, "Докладная_записка.pdf", "Докладная записка",
            [f"Сообщаю о задержке еженедельного отчёта сотрудником {_fio(e_worker)}."],
            actor_id=actor_id, fast=fast, on=d(-2),
        )
        self._attach_extra(
            "reprimands", rep_unreg, "Объяснительная_работника.pdf", "Объяснительная записка",
            ["Отчёт задержан в связи со сведением первичных данных по смежным задачам."],
            actor_id=actor_id, fast=fast, sign=_fio(e_worker), on=d(-1),
        )
        files_count += 2

        # 2.2 Зарегистрировано сегодня → срок 3 рабочих дня идёт, просрочки нет
        rep_active = self._create_doc("reprimands", {
            "employee_id": e2.pk,
            "severity": ReprimandSeverity.REPRIMAND,
            "event_date": d(-3),
            "reason": "Опоздание на производственное совещание более чем на 1 час без уважительной причины",
            "basis": "Докладная записка табельщика, акт об отсутствии на рабочем месте",
        }, created, approve=True, reg_date=today, actor_id=actor_id)
        self._attach_signed("reprimands", rep_active, "Приказ_о_выговоре_подписанный.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "reprimands", rep_active, "Акт_об_опоздании.pdf", "Акт об опоздании на работу",
            [f"Составлен в том, что {_fio(e2)} отсутствовал(а) на совещании {d(-3):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, on=d(-3),
        )
        files_count += 2

        # 2.3 ВАЖНОЕ ОГРАНИЧЕНИЕ: работник нажал «Ознакомлен(а)» в системе, но бумажной
        #     отметки кадровика нет → срок 3 рабочих дня ПРОШЁЛ (overdue=True)!
        rep_overdue = self._create_doc("reprimands", {
            "employee_id": e3.pk,
            "severity": ReprimandSeverity.REPRIMAND,
            "event_date": d(-12),
            "reason": "Нарушение регламента сдачи первичной документации по объекту",
            "basis": "Служебная записка главного бухгалтера, объяснительная работника",
        }, created, approve=True, reg_date=d(-10), actor_id=actor_id)
        self._mark_electronic("reprimands", rep_overdue, e3, on=d(-9))
        self._attach_signed("reprimands", rep_overdue, "Приказ_о_взыскании_скан.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "reprimands", rep_overdue, "Служебная_записка_главбуха.pdf",
            "Служебная записка",
            [f"Первичные акты по участку сотрудника {_fio(e3)} переданы с нарушением срока."],
            actor_id=actor_id, fast=fast, on=d(-11),
        )
        files_count += 2

        # 2.4 Отказ от подписи (ст. 65 п. 5 ТК РК) — оформлен актом вовремя, срок закрыт
        rep_refused = self._create_doc("reprimands", {
            "employee_id": e4.pk,
            "severity": ReprimandSeverity.SEVERE,
            "event_date": d(-9),
            "reason": "Нарушение требований охраны труда при осмотре строительной площадки",
            "basis": "Предписание инженера по ОТ и ТБ, акт расследования",
        }, created, approve=True, reg_date=d(-8), actor_id=actor_id)
        self._mark_hr(
            "reprimands", rep_refused.pk, e4, method=AckMethod.REFUSED, on=d(-7),
            note="Акт об отказе от подписи № 2, запись в приказе (ст. 65 п. 5 ТК РК)",
            actor_id=actor_id,
        )
        self._attach_signed(
            "reprimands", rep_refused, "Приказ_с_записью_об_отказе.pdf",
            actor_id=actor_id, fast=fast,
            note="Подписан руководителем · Внесена запись об отказе от подписи (акт № 2)",
        )
        self._attach_extra(
            "reprimands", rep_refused, "Акт_об_отказе_от_подписи_N2.pdf",
            "Акт № 2 об отказе работника от подписи",
            [
                f"Работник {_fio(e4)} с приказом о дисциплинарном взыскании ознакомлен устно "
                f"{d(-7):%d.%m.%Y}, от подтверждения ознакомления подписью отказался.",
                "Настоящий акт составлен в присутствии двух свидетелей в соответствии с п. 5 ст. 65 ТК РК.",
            ],
            actor_id=actor_id, fast=fast, sign="Менеджер по кадрам / свидетели", on=d(-7),
        )
        files_count += 2

        # ── 3. ПРЕМИИ (bonuses, журнал «п») ─────────────────────────────────
        bonus_ack = self._create_doc("bonuses", {
            "employee_id": e_worker.pk,
            "kind": BonusKind.KPI,
            "amount": Decimal("250000.00"),
            "period": "Ноябрь 2026",
            "basis": "Служебная записка о выполнении показателей KPI за ноябрь 2026 г.",
            "comment": "Ознакомлен работником в системе",
        }, created, approve=True, reg_date=d(-3), actor_id=actor_id)
        self._mark_electronic("bonuses", bonus_ack, e_worker, on=d(-2))
        self._attach_signed("bonuses", bonus_ack, "Приказ_о_премировании_KPI.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "bonuses", bonus_ack, "Расчёт_KPI_ноябрь.pdf", "Лист оценки KPI",
            [f"Сотрудник: {_fio(e_worker)}. Итоговый коэффициент KPI: 112%. Сумма: 250 000 ₸."],
            actor_id=actor_id, fast=fast, on=d(-4),
        )
        files_count += 2

        bonus_pending = self._create_doc("bonuses", {
            "employee_id": e3.pk,
            "kind": BonusKind.ONE_TIME,
            "amount": Decimal("180000.00"),
            "period": "IV квартал 2026",
            "basis": "Представление руководителя дирекции по итогам досрочной сдачи этапа",
            "comment": "Ждёт ознакомления работника",
        }, created, approve=True, reg_date=d(-1), actor_id=actor_id)
        self._attach_signed("bonuses", bonus_pending, "Приказ_о_разовой_премии.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "bonuses", bonus_pending, "Представление_на_премию.pdf",
            "Представление к премированию",
            [f"Прошу премировать сотрудника {_fio(e3)} в размере 180 000 ₸."],
            actor_id=actor_id, fast=fast, on=d(-2),
        )
        files_count += 2

        self._create_doc("bonuses", {
            "employee_id": e0.pk,
            "kind": BonusKind.ANNUAL,
            "amount": Decimal("450000.00"),
            "period": "2026 год",
            "basis": "Положение об оплате труда и премировании",
            "comment": "Черновик премии — печать с пометкой ПРОЕКТ",
        }, created, approve=False, reg_date=None, actor_id=actor_id)

        # ── 4. ПООЩРЕНИЯ БЕЗ ДЕНЕГ (awards, не согласуются, журнал «п») ─────
        award_paper = self._create_doc("awards", {
            "employee_id": e4.pk,
            "kind": AwardKind.CERTIFICATE,
            "title": "За вклад в развитие инженерных стандартов и наставничество",
            "awarded_at": d(-5),
            "basis": "Представление технического директора",
            "note": "Зарегистрировано и подписано на бумаге",
        }, created, approve=False, reg_date=d(-5), actor_id=actor_id)
        self._mark_hr("awards", award_paper.pk, e4, method=AckMethod.PAPER, on=d(-4),
                      note="Грамота вручена на общем собрании", actor_id=actor_id)
        self._attach_signed("awards", award_paper, "Приказ_о_награждении_грамотой.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "awards", award_paper, "Представление_к_почётной_грамоте.pdf",
            "Представление к награждению Почётной грамотой",
            [f"Характеристика достижений сотрудника {_fio(e4)} за 2026 год."],
            actor_id=actor_id, fast=fast, on=d(-6),
        )
        files_count += 2

        award_pending = self._create_doc("awards", {
            "employee_id": e_worker.pk,
            "kind": AwardKind.GRATITUDE,
            "title": "За образцовую подготовку документации к аудиту",
            "awarded_at": d(-1),
            "basis": "Ходатайство руководителя дирекции",
            "note": "Ждёт ознакомления работника в профиле (без регистрации)",
        }, created, approve=False, reg_date=None, actor_id=actor_id)
        self._attach_extra(
            "awards", award_pending, "Ходатайство_о_благодарности.pdf",
            "Ходатайство об объявлении благодарности",
            [f"Прошу объявить благодарность сотруднику {_fio(e_worker)}."],
            actor_id=actor_id, fast=fast, on=d(-1),
        )
        files_count += 1

        # ── 5. ОТПУСКА (leave-requests, журнал «о») ─────────────────────────
        leave_both = self._create_doc("leave-requests", {
            "employee_id": e5.pk,
            "kind": LeaveKind.ANNUAL,
            "date_from": d(20),
            "date_to": d(33),
            "basis": f"Личное заявление {_fio(e5)}, график отпусков",
            "comment": "Обе отметки: в системе и подпись на бумаге",
        }, created, approve=True, reg_date=d(-3), actor_id=actor_id)
        self._mark_electronic("leave-requests", leave_both, e5, on=d(-2))
        self._mark_hr("leave-requests", leave_both.pk, e5, method=AckMethod.PAPER, on=d(-1),
                      note="Подпись на оригинале приказа", actor_id=actor_id)
        self._attach_signed("leave-requests", leave_both, "Приказ_об_отпуске_подписанный.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "leave-requests", leave_both, "Заявление_на_ежегодный_отпуск.pdf",
            "Заявление о предоставлении отпуска",
            [f"Прошу предоставить ежегодный оплачиваемый отпуск с {d(20):%d.%m.%Y} по {d(33):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, sign=_fio(e5), on=d(-5),
        )
        files_count += 2

        leave_mailed = self._create_doc("leave-requests", {
            "employee_id": e4.pk,
            "kind": LeaveKind.UNPAID,
            "date_from": d(-2),
            "date_to": d(4),
            "basis": f"Личное заявление {_fio(e4)} по семейным обстоятельствам",
            "comment": "Ознакомлен заказным письмом; отпуск идёт сейчас",
        }, created, approve=True, reg_date=d(-3), actor_id=actor_id)
        self._mark_hr(
            "leave-requests", leave_mailed.pk, e4, method=AckMethod.MAILED, on=d(-2),
            note="АО «Казпочта», заказное письмо с уведомлением РПО № KZ440192837KZ",
            actor_id=actor_id,
        )
        self._attach_signed("leave-requests", leave_mailed, "Приказ_отпуск_без_содержания.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "leave-requests", leave_mailed, "Заявление_без_содержания.pdf",
            "Заявление об отпуске без сохранения заработной платы",
            [f"Прошу предоставить отпуск без сохранения заработной платы с {d(-2):%d.%m.%Y} по {d(4):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, sign=_fio(e4), on=d(-4),
        )
        self._attach_extra(
            "leave-requests", leave_mailed, "Квитанция_Казпочта_РПО.pdf",
            "Квитанция приёма заказного отправления",
            ["АО «Казпочта». Отправление РПО № KZ440192837KZ с уведомлением о вручении принято."],
            actor_id=actor_id, fast=fast, on=d(-2),
        )
        files_count += 3

        leave_pending = self._create_doc("leave-requests", {
            "employee_id": e_worker.pk,
            "kind": LeaveKind.STUDY,
            "date_from": d(25),
            "date_to": d(31),
            "basis": f"Заявление {_fio(e_worker)}, справка-вызов учебного заведения № 412",
            "comment": "Ждёт ознакомления работника в профиле",
        }, created, approve=True, reg_date=today, actor_id=actor_id)
        self._attach_signed("leave-requests", leave_pending, "Приказ_об_учебном_отпуске.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "leave-requests", leave_pending, "Заявление_учебный_отпуск.pdf",
            "Заявление о предоставлении учебного отпуска",
            [f"Прошу предоставить учебный отпуск на период сессии с {d(25):%d.%m.%Y} по {d(31):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, sign=_fio(e_worker), on=d(-2),
        )
        self._attach_extra(
            "leave-requests", leave_pending, "Справка_вызов_ВУЗа.pdf",
            "Справка-вызов № 412",
            [f"Подтверждает вызов магистранта {_fio(e_worker)} на экзаменационную сессию."],
            actor_id=actor_id, fast=fast, on=d(-3),
        )
        files_count += 3

        # ── 6. КОМАНДИРОВКИ (business-trips, журнал «км») ───────────────────
        trip_remind = self._create_doc("business-trips", {
            "employee_id": e_worker.pk,
            "destination": "г. Астана",
            "country": "KZ",
            "purpose": "Рабочее совещание с заказчиком и согласование календарного графика работ",
            "date_from": d(4),
            "date_to": d(7),
            "estimated_cost": Decimal("320000.00"),
            "basis": "Служебная записка руководителя дирекции",
        }, created, approve=True, reg_date=today, actor_id=actor_id)
        self._attach_signed("business-trips", trip_remind, "Приказ_о_командировке_Астана.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "business-trips", trip_remind, "Служебная_записка_на_командировку.pdf",
            "Служебная записка о направлении в командировку",
            [f"Прошу направить {_fio(e_worker)} в г. Астана с {d(4):%d.%m.%Y} по {d(7):%d.%m.%Y}."],
            actor_id=actor_id, fast=fast, on=d(-1),
        )
        self._attach_extra(
            "business-trips", trip_remind, "Смета_командировочных_расходов.pdf",
            "Смета командировочных расходов",
            ["Проезд: 95 000 ₸. Проживание (3 сут.): 165 000 ₸. Суточные: 60 000 ₸. Итого: 320 000 ₸."],
            actor_id=actor_id, fast=fast, on=d(-1),
        )
        self._attach_extra(
            "business-trips", trip_remind, "Приглашение_заказчика.pdf",
            "Письмо-приглашение на производственное совещание",
            ["Приглашаем представителя компании на очное рассмотрение графика работ в г. Астана."],
            actor_id=actor_id, fast=fast, on=d(-2),
        )
        files_count += 4
        if e_worker.user_id is not None:
            try:
                acks.remind(docs.SPECS["business-trips"], trip_remind.pk, ALL_CTX,
                            actor_id=actor_id)
            except ServiceDisabled:
                pass

        trip_done = self._create_doc("business-trips", {
            "employee_id": e2.pk,
            "destination": "г. Алматы",
            "country": "KZ",
            "purpose": "Авторский надзор и приёмка скрытых работ на объекте",
            "date_from": d(-8),
            "date_to": d(-5),
            "estimated_cost": Decimal("245000.00"),
            "basis": "Служебная записка технического директора",
        }, created, approve=True, reg_date=d(-9), actor_id=actor_id)
        self._mark_electronic("business-trips", trip_done, e2, on=d(-9))
        self._mark_hr("business-trips", trip_done.pk, e2, method=AckMethod.PAPER, on=d(-9),
                      note="Подпись до выезда", actor_id=actor_id)
        self._attach_signed("business-trips", trip_done, "Приказ_о_командировке_Алматы.pdf",
                            actor_id=actor_id, fast=fast)
        self._attach_extra(
            "business-trips", trip_done, "Авансовый_отчёт_с_чеками.pdf",
            "Авансовый отчёт по командировке",
            [f"Сотрудник: {_fio(e2)}. Израсходовано по документам: 238 400 ₸. Посадочные талоны приложены."],
            actor_id=actor_id, fast=fast, sign=_fio(e2), on=d(-4),
        )
        files_count += 2

        # ── 7. ГРАФИКИ ОТПУСКОВ (vacation-schedules, шапка «УТВЕРЖДАЮ») ─────
        year_approved, year_draft = self._free_schedule_years(today, count=2)
        sched_spec = docs.SPECS["vacation-schedules"]
        sched = docs.create(sched_spec, {
            "year": year_approved,
            "basis": f"Ст. 93 ТК РК, предложения руководителей подразделений на {year_approved} год",
            "comment": "Утверждённый график: частичное ознакомление N из M, в профиле — только свои строки",
        }, ALL_CTX)
        created.setdefault("vacation-schedules", []).append(sched.pk)

        schedule_people = emps[: min(5, len(emps))]
        month_slots = ((7, 1, 14), (8, 3, 16), (9, 7, 20), (11, 2, 15))
        # У основного демо-работника — две части разделённого отпуска, чтобы в профиле
        # и в его личном PDF были видны обе его строки и ни одной чужой.
        docs.add_line(sched.pk, {
            "employee_id": e_worker.pk,
            "date_from": dt.date(year_approved, 6, 15),
            "date_to": dt.date(year_approved, 6, 28),
        }, ALL_CTX)
        docs.add_line(sched.pk, {
            "employee_id": e_worker.pk,
            "date_from": dt.date(year_approved, 10, 5),
            "date_to": dt.date(year_approved, 10, 14),
        }, ALL_CTX)
        slot_idx = 0
        for person in schedule_people:
            if person.pk == e_worker.pk:
                continue
            m_num, day_a, day_b = month_slots[slot_idx % len(month_slots)]
            slot_idx += 1
            docs.add_line(sched.pk, {
                "employee_id": person.pk,
                "date_from": dt.date(year_approved, m_num, day_a),
                "date_to": dt.date(year_approved, m_num, day_b),
            }, ALL_CTX)

        VacationSchedule.objects.filter(pk=sched.pk).update(approval_state="approved")
        sched = docs.register_doc(
            sched_spec, sched.pk, ALL_CTX, user_id=actor_id, reg_date=d(-4), may_override=True,
        )
        # Отмечаем часть сотрудников (например 2 из 5), чтобы в списке горело «2 из 5»
        self._mark_hr("vacation-schedules", sched.pk, e0, method=AckMethod.PAPER, on=d(-3),
                      note="Лист ознакомления", actor_id=actor_id)
        if len(schedule_people) >= 3:
            last_person = schedule_people[-1]
            if last_person.pk != e_worker.pk:
                self._mark_electronic("vacation-schedules", sched, last_person, on=d(-2))
        self._attach_signed(
            "vacation-schedules", sched, f"График_отпусков_{year_approved}_утверждённый.pdf",
            actor_id=actor_id, fast=fast,
        )
        self._attach_extra(
            "vacation-schedules", sched, f"Свод_пожеланий_отделов_{year_approved}.pdf",
            f"Протокол сбора пожеланий по отпускам на {year_approved} год",
            ["Сводные предложения руководителей структурных подразделений учтены при формировании графика."],
            actor_id=actor_id, fast=fast, on=d(-6),
        )
        files_count += 2

        # Черновик графика отпусков — шапка «УТВЕРЖДАЮ» + красная пометка «ПРОЕКТ»
        sched_draft = docs.create(sched_spec, {
            "year": year_draft,
            "basis": f"Проект графика отпусков на {year_draft} год",
            "comment": "Черновик графика для проверки печати с пометкой ПРОЕКТ",
        }, ALL_CTX)
        created.setdefault("vacation-schedules", []).append(sched_draft.pk)
        for idx, person in enumerate(emps[: min(3, len(emps))]):
            docs.add_line(sched_draft.pk, {
                "employee_id": person.pk,
                "date_from": dt.date(year_draft, 6 + idx, 1),
                "date_to": dt.date(year_draft, 6 + idx, 14),
            }, ALL_CTX)

        self._write_state(created)
        worker_email = self._user_email(e_worker.user_id)
        return {
            "counts": {k: len(v) for k, v in created.items()},
            "files": files_count,
            "worker_name": _fio(e_worker),
            "worker_email": worker_email or e_worker.email,
            "overdue_reprimand_id": rep_overdue.pk,
            "unreg_reprimand_id": rep_unreg.pk,
            "schedule_year": year_approved,
        }

    @staticmethod
    def _user_email(user_id: int | None) -> str | None:
        if not user_id:
            return None
        try:
            rows = users.get_users_brief([user_id])
        except ServiceDisabled:
            return None
        return rows[0].get("email") if rows else None

    def _print_summary(self, slug: str, info: dict) -> None:
        counts = ", ".join(f"{k}: {v}" for k, v in info["counts"].items())
        self.stdout.write(
            f"[{slug}] создано документов ({counts}), файлов: {info['files']}; "
            f"основной работник для /myprofile: {info['worker_name']} ({info['worker_email']}); "
            f"взыскание с просрочкой под роспись: #{info['overdue_reprimand_id']}, "
            f"взыскание без регистрации: #{info['unreg_reprimand_id']}, "
            f"утверждённый график: {info['schedule_year']}."
        )
