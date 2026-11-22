"""bpp_assign_roles: должности холдинга получают роли модуля."""

import pytest
from django.core.management import call_command

from apps.access.models import PositionRole
from apps.hr.models import Department, Position


@pytest.mark.django_db
def test_positions_get_roles(company_context):
    dep = Department.objects.create(name="Финансы", path="fin")
    fd = Position.objects.create(title="Финансовый директор", department=dep, weight=110)
    buh = Position.objects.create(title="Главный бухгалтер", department=dep, weight=610)
    call_command("bpp_assign_roles", "--company", company_context["slug"])
    given = set(PositionRole.objects.values_list("position_id", "role__code"))
    assert {(fd.id, "bpp-fd"), (buh.id, "bpp-buh")} <= given
    call_command("bpp_assign_roles", "--company", company_context["slug"])  # идемпотентно
    assert PositionRole.objects.filter(role__code="bpp-fd").count() == 1


# ── Держатели bpp-adm (M-15, M-42 ревью связности 22.11) ───────────────────


def _run(slug, *extra):
    from io import StringIO

    out = StringIO()
    call_command("bpp_assign_roles", "--company", slug, *extra, stdout=out)
    return out.getvalue()


@pytest.mark.django_db
def test_warns_when_nobody_holds_bpp_adm(company_context):
    """bpp-adm выдаётся лично — команда его не раздаёт, но обязана сказать,
    что без него переназначение плана и администрирование модуля без хозяина,
    и назвать команду выдачи."""
    slug = company_context["slug"]
    out = _run(slug)
    assert "bpp-adm" in out
    assert f"access_grant --company {slug} --role bpp-adm --user" in out
    assert "bpp-adm" in _run(slug, "--dry-run")


@pytest.mark.django_db
def test_no_warning_when_bpp_adm_is_held(company_context):
    from apps.access.models import Role, RoleAssignment, ScopeKind

    slug = company_context["slug"]
    RoleAssignment.objects.create(company_slug=slug, user_id=42,
                                  role=Role.objects.get(code="bpp-adm"),
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    assert "access_grant" not in _run(slug)
