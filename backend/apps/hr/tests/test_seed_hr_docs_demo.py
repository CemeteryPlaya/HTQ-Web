"""Тесты команды ``seed_hr_docs_demo``: наполнение кадровых документов,
файлов, печатных форм, ознакомлений (включая ст. 65 п. 5 ТК РК), идемпотентность
и ``--purge``."""

from __future__ import annotations

import datetime as dt
import io

import pytest
from django.core.management import CommandError, call_command
from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.bpp.tests.test_files import memory_storage  # noqa: F401  (фикстура S3 в памяти)
from apps.files import interface as files
from apps.hr.management.commands.seed_hr_docs_demo import Command as SeedCommand
from apps.hr.models import (
    Award,
    Bonus,
    BusinessTrip,
    Department,
    DocAcknowledgement,
    DocRegistration,
    Employee,
    LeaveRequest,
    PersonnelOrder,
    Position,
    Reprimand,
    VacationSchedule,
)
from apps.hr.services import absences
from apps.hr.services import acknowledgements as acks
from apps.hr.services import employee_groups_service as groups_svc
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import hr_documents_service as docs
from apps.hr.tests.conftest import make_user
from apps.tasks import interface as tasks_iface
from apps.users.models import User
from htqweb.authn.jwt import issue_token_pair
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db

ALL = docs.Ctx(department_id=None, sees_salary=True, edits_salary=True)
NO_SALARY = docs.Ctx(department_id=None, sees_salary=False, edits_salary=False)


@pytest.fixture
def demo_staff(db, company_row):
    """Штат компании из пяти сотрудников с учётными записями + кадровик hr-lead."""
    dept_ops = Department.objects.create(name="Операционный отдел", path="seed-ops")
    dept_pto = Department.objects.create(name="ПТО", path="seed-pto")
    pos_hr = Position.objects.create(title="Менеджер по кадрам", department=dept_ops, weight=310)
    pos_eng = Position.objects.create(title="Инженер ПТО", department=dept_pto, weight=650)
    pos_buy = Position.objects.create(title="Менеджер по закупкам", department=dept_ops, weight=670)

    people = [
        ("Сулейменова", "Динара", "suleymenova.seed@htq.test", pos_hr),
        ("Дюсенов", "Марат", "dyusenov.seed@htq.test", pos_buy),
        ("Садыков", "Арман", "sadykov.seed@htq.test", pos_eng),
        ("Ермеков", "Тимур", "ermekov.seed@htq.test", pos_eng),
        ("Сейткали", "Айдана", "seytkali.seed@htq.test", pos_buy),
    ]
    employees: list[Employee] = []
    for idx, (last, first, email, pos) in enumerate(people):
        user = make_user(email, first_name=first, last_name=last)
        emp = Employee.objects.create(
            first_name=first,
            last_name=last,
            email=email,
            department=pos.department,
            position=pos,
            hire_date=dt.date(2025, 1, 10 + idx),
            user_id=user.id,
        )
        employees.append(emp)

    hr_lead_role = Role.objects.get(code="hr-lead")
    RoleAssignment.objects.create(
        company_slug=company_row,
        user_id=employees[0].user_id,
        role=hr_lead_role,
        scope_kind=ScopeKind.COMPANY,
        scope_id=None,
    )
    return {"slug": company_row, "employees": employees, "hr": employees[0]}


def _run(*args, **kwargs) -> str:
    out = io.StringIO()
    call_command("seed_hr_docs_demo", *args, stdout=out, **kwargs)
    return out.getvalue()


def test_refuses_non_local_db_host():
    cmd = SeedCommand()
    with pytest.raises(CommandError, match="не похож на локальную БД"):
        cmd._assert_local(force=False, host="db.prod.htq.group")


def test_seed_creates_all_scenarios_is_idempotent_and_purges_cleanly(
    demo_staff, memory_storage,  # noqa: F811
):
    slug = demo_staff["slug"]
    emps = demo_staff["employees"]

    # «Проект» компании (как после seed_bpp_demo): демо-объекты станут его
    # площадками (26.11).
    from apps.project.models import Project as BppProject

    with use_company(slug):
        bpp_project = BppProject.objects.create(code="ДЕМО-01", name="Демо-проект", country_code="KZ")

    # Чужой ручной документ не должен пострадать от --purge.
    manual_award = Award.objects.create(
        employee=emps[0], kind="gratitude", title="Ручная запись", awarded_at=dt.date(2026, 5, 1),
    )

    first_out = _run(company=slug)
    assert "Готово." in first_out
    assert PersonnelOrder.objects.count() == 4
    assert Reprimand.objects.count() == 4
    assert Bonus.objects.count() == 3
    assert Award.objects.count() == 3  # 1 ручная + 2 демо
    assert LeaveRequest.objects.count() == 3
    # Две командировки документов + на объекты (25.11): идущая на «Аккудуке»,
    # будущая на ГРЭС-2 и одна на согласовании.
    assert BusinessTrip.objects.count() == 5
    assert BusinessTrip.objects.exclude(site_id=None).count() == 3
    assert VacationSchedule.objects.count() == 2
    assert DocRegistration.objects.count() >= 12
    assert DocAcknowledgement.objects.count() >= 9

    with use_company(slug):
        # 1. Подписанный экземпляр v1 → v2 и приложения в apps.files.
        versioned_order = PersonnelOrder.objects.get(comment__contains="v1 → v2")
        current_signed = files.current_files(
            "hr.personnel_order", versioned_order.pk, "hr_order_signed",
        )
        assert len(current_signed) == 1
        assert current_signed[0]["version_no"] == 2
        assert len(files.current_files("hr.personnel_order", versioned_order.pk, "hr_order_file")) == 2

        # 2. Четыре случая взысканий по ст. 65 п. 5 ТК РК.
        rep_spec = docs.SPECS["reprimands"]
        summaries = [
            acks.summary(rep_spec, docs.get(rep_spec, r.pk, ALL))
            for r in Reprimand.objects.order_by("pk")
        ]
        # Незарегистрированное: подсказка зарегистрировать.
        assert any(s["needs_registration"] is True and s["deadline"] is None for s in summaries)
        # Свежее зарегистрированное: срок идёт, просрочки нет.
        assert any(
            s["deadline"] is not None
            and not s["persons"][0]["acknowledged"]
            and s["persons"][0]["overdue"] is False
            for s in summaries
        )
        # Прочитано в системе (electronic), но нет подписи кадровика → overdue=True!
        assert any(
            s["persons"][0]["electronic"] is not None
            and s["persons"][0]["hr_mark"] is None
            and s["persons"][0]["overdue"] is True
            for s in summaries
        )
        # Отказ от подписи по акту → срок закрыт (overdue=False).
        assert any(
            s["persons"][0]["hr_mark"] is not None
            and s["persons"][0]["hr_mark"]["method"] == "refused"
            and s["persons"][0]["overdue"] is False
            for s in summaries
        )

        # 3. Печатная форма: черновик с «ПРОЕКТ», оклад по праву, график с «УТВЕРЖДАЮ».
        draft_order = PersonnelOrder.objects.get(approval_state="draft")
        draft_html = printing.render_html(
            docs.SPECS["orders"], docs.get(docs.SPECS["orders"], draft_order.pk, ALL), ALL,
        )
        assert "ПРОЕКТ" in draft_html and "620 000 ₸" in draft_html
        no_sal_html = printing.render_html(
            docs.SPECS["orders"],
            docs.get(docs.SPECS["orders"], draft_order.pk, NO_SALARY),
            NO_SALARY,
        )
        assert "Оклад" not in no_sal_html

        approved_sched = VacationSchedule.objects.get(approval_state="approved")
        sched_html = printing.render_html(
            docs.SPECS["vacation-schedules"],
            docs.get(docs.SPECS["vacation-schedules"], approved_sched.pk, ALL),
            ALL,
        )
        assert "УТВЕРЖДАЮ" in sched_html and "ПРОЕКТ" not in sched_html
        worker = SeedCommand._pick_employees()[1]

    # 4. Сторона работника (/api/hr/v1/me/hr-documents): видит свои ожидающие и
    #    в графике отпусков — только свои две строки (разделённый отпуск).
    user = User.objects.get(pk=worker.user_id)
    token = issue_token_pair(user, company_slug=slug)["access"]
    headers = {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    me_resp = Client().get("/api/hr/v1/me/hr-documents", **headers)
    assert me_resp.status_code == 200
    me_body = me_resp.json()
    assert me_body["linked"] is True and me_body["pending"] >= 4
    sched_items = [i for i in me_body["items"] if i["doc"] == "vacation-schedules"]
    assert len(sched_items) == 1
    assert len(sched_items[0]["form"]["table"]["rows"]) == 2

    # 5. Объекты, места работы, командировка сейчас и анкета Т-2 (25.11).
    with use_company(slug):
        cards = {c["name"]: c for c in tasks_iface.site_cards()}
        assert cards["Аккудук"]["region"] == "Кыргызстан"
        assert cards["ПС 500 кВ «Шымкент»"]["status"] == "suspended"
        assert cards["Карагандинская ТЭЦ-3"]["status"] == "closed"
        on_sites = Employee.objects.exclude(site_id=None)
        assert on_sites.count() == 2
        assert worker.pk not in set(on_sites.values_list("pk", flat=True))
        # Командировки с проекта на проект: люди объектов едут на ДРУГОЙ объект,
        # одна командировка идёт сейчас — в реестре вместо «Активен» её подпись.
        today = timezone.localdate()
        site_trips = BusinessTrip.objects.exclude(site_id=None).select_related("employee")
        assert site_trips.count() == 3
        for trip in site_trips:
            assert trip.employee.site_id is not None and trip.employee.site_id != trip.site_id
        now = site_trips.get(approval_state="approved", date_from__lte=today, date_to__gte=today)
        label = absences.current([now.employee_id], today)[now.employee_id]["label"]
        assert now.destination in label
        assert site_trips.filter(approval_state="pending").count() == 1
        # Объекты — площадки «Проекта» (26.11): связь доской задач проекта.
        linked = tasks_iface.site_projects([cards["Аккудук"]["id"]])[cards["Аккудук"]["id"]]
        assert [p["project_ref"] for p in linked] == [str(bpp_project.id)]
        anketa = groups_svc.read(worker.pk)
        assert [len(r["files"]) for r in anketa["education"]] == [1, 1]
        assert [len(r["files"]) for r in anketa["experience"]] == [1, 0]

    # 6. Повторный запуск идемпотентен: ни документов, ни объектов, ни строк анкеты.
    second_out = _run(company=slug)
    assert "уже есть" in second_out and "уже заведены" in second_out
    assert PersonnelOrder.objects.count() == 4
    assert BusinessTrip.objects.count() == 5
    with use_company(slug):
        assert len(groups_svc.read(worker.pk)["education"]) == 2

    # 7. --purge удаляет только демо-записи, оставляя ручную; места работы и
    #    анкета возвращаются как были.
    purge_out = _run(company=slug, purge=True)
    assert "удалено демо-документов: 20" in purge_out
    assert "командировок удалено — 3" in purge_out
    assert PersonnelOrder.objects.count() == 0
    assert Reprimand.objects.count() == 0
    assert BusinessTrip.objects.count() == 0
    assert VacationSchedule.objects.count() == 0
    assert Award.objects.filter(pk=manual_award.pk).exists()
    assert not Employee.objects.exclude(site_id=None).exists()
    with use_company(slug):
        assert tasks_iface.site_projects([cards["Аккудук"]["id"]]) == {}   # свои связи сняты
        assert groups_svc.read(worker.pk) == {"education": [], "experience": [], "relatives": []}
