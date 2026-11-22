"""«Ждёт вашего согласования» гаснет, когда ждать больше нечего (M-05, ревью 22.11).

Колокольчик ``signoff.awaiting_you`` раньше оставался непрочитанным после
решения и после отзыва согласования: человек видел «ждёт вас» по документу,
решать который ему уже нечего. Правило одно, и оно не зависит от того, каким
путём задача закрылась (своё решение, кворум «достаточно одного», отказ
другого согласующего, отзыв): уведомление о предмете гаснет у каждого, у кого
не осталось открытой задачи на активном этапе процесса.
"""

from __future__ import annotations

import pytest

from apps.notifications.models import Notification
from apps.signoff.models import Quorum
from apps.signoff.services import engine
from apps.signoff.tests.helpers import SUBJECT, make_doc, make_route, make_user, share_position
from apps.signoff.tests.testapp import hooks

pytestmark = pytest.mark.django_db

AWAITING = "signoff.awaiting_you"


@pytest.fixture(autouse=True)
def _reset_calls():
    hooks.reset()
    yield
    hooks.reset()


def _awaiting(user, *, unread=None):
    rows = Notification.objects.filter(recipient_id=user.pk, event=AWAITING)
    if unread is not None:
        rows = rows.filter(is_read=not unread)
    return rows


def _task(process, user):
    return engine.ApprovalTask.objects.get(stage__process=process, user_id=user.pk,
                                           stage__state="active", state="pending")


def test_own_approval_marks_awaiting_read():
    a = make_user("a")
    make_route([(1, "Первый", Quorum.ANY, [a.pk])])
    process = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk)
    assert _awaiting(a, unread=True).count() == 1

    engine.act(task_id=_task(process, a).pk, actor_id=a.pk, decision="approve")

    row = _awaiting(a).get()
    assert row.is_read and row.read_at is not None


def test_next_stage_approver_keeps_the_fresh_notification():
    a, b = make_user("a"), make_user("b")
    make_route([(1, "Первый", Quorum.ANY, [a.pk]), (2, "Второй", Quorum.ANY, [b.pk])])
    process = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk)

    engine.act(task_id=_task(process, a).pk, actor_id=a.pk, decision="approve")

    assert _awaiting(a, unread=True).count() == 0
    assert _awaiting(b, unread=True).count() == 1


def test_same_person_on_the_next_stage_gets_a_new_unread_one():
    a = make_user("a")
    make_route([(1, "Первый", Quorum.ANY, [a.pk]), (2, "Второй", Quorum.ANY, [a.pk])])
    process = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk)

    engine.act(task_id=_task(process, a).pk, actor_id=a.pk, decision="approve")

    # Решать по-прежнему есть что — «ждёт вас» горит.
    assert _awaiting(a, unread=True).exists()


def test_quorum_any_colleague_is_released_too():
    # Кворум «any» — по должности: оба держатели ОДНОЙ должности.
    a, b = make_user("a"), make_user("b")
    share_position(a, b)
    make_route([(1, "Первый", Quorum.ANY, [a.pk])])
    process = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk)
    assert _awaiting(b, unread=True).count() == 1

    engine.act(task_id=_task(process, a).pk, actor_id=a.pk, decision="approve")

    assert _awaiting(b, unread=True).count() == 0


def test_rejection_releases_everyone_still_waiting():
    a, b = make_user("a"), make_user("b")
    make_route([(1, "Первый", Quorum.ALL, [a.pk, b.pk])])
    process = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk)

    engine.act(task_id=_task(process, a).pk, actor_id=a.pk, decision="reject",
               comment="не годится")

    assert _awaiting(a, unread=True).count() == 0
    assert _awaiting(b, unread=True).count() == 0


def test_cancel_releases_everyone_and_leaves_other_subjects_alone():
    a, author = make_user("a"), make_user("author")
    make_route([(1, "Первый", Quorum.ANY, [a.pk])])
    process = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk,
                           initiator_id=author.pk)
    other = engine.start(subject_type=SUBJECT, subject_id=make_doc().pk)

    engine.cancel(process_id=process.pk, actor_id=author.pk)

    target_ids = set(_awaiting(a, unread=True).values_list("target_id", flat=True))
    assert target_ids == {str(other.subject_id)}
    # Итог инициатору — отдельное событие, его отзыв не гасит.
    assert Notification.objects.filter(recipient_id=author.pk, event="signoff.cancelled",
                                       is_read=False).exists()
