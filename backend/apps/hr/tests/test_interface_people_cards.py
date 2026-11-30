"""``hr.interface.people_cards`` — должность и отдел людей по id учёток для
карточки человека при наведении на аватар (волна 1 доработок, п.10): только
действующие кадровые карточки, одной выборкой."""

from datetime import date

import pytest

from apps.hr import interface
from apps.hr.models import Department, Employee, EmployeeStatus, Position

pytestmark = pytest.mark.django_db


@pytest.fixture
def it_dept():
    return Department.objects.create(name="ИТ", path="pc_it")


@pytest.fixture
def engineer(it_dept):
    return Position.objects.create(title="Инженер", department=it_dept, weight=10)


def _employee(department, position, last, email, user_id, **kw):
    return Employee.objects.create(last_name=last, first_name="Иван", email=email,
                                   department=department, position=position,
                                   hire_date=date(2024, 1, 9), user_id=user_id, **kw)


def test_people_cards_returns_position_and_department(it_dept, engineer):
    _employee(it_dept, engineer, "Иванов", "pc1@htq.test", 8101)

    assert interface.people_cards([8101]) == {
        8101: {"position_title": "Инженер", "department_name": "ИТ"},
    }


def test_people_cards_skips_inactive_and_unknown(it_dept, engineer):
    _employee(it_dept, engineer, "Удалённый", "pc1@htq.test", 8101, is_deleted=True)
    _employee(it_dept, engineer, "Уволенный", "pc2@htq.test", 8102,
              status=EmployeeStatus.TERMINATED)

    assert interface.people_cards([8101, 8102, 8199]) == {}


def test_people_cards_single_query(it_dept, engineer, django_assert_num_queries):
    for uid, email in ((8101, "pc1@htq.test"), (8102, "pc2@htq.test"), (8103, "pc3@htq.test")):
        _employee(it_dept, engineer, "Иванов", email, uid)
    interface.people_cards([8101])          # прогрев кэша ServiceStatus «hr»

    with django_assert_num_queries(1):
        cards = interface.people_cards([8101, 8102, 8103])
    assert set(cards) == {8101, 8102, 8103}

    with django_assert_num_queries(0):
        assert interface.people_cards([]) == {}
