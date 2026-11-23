"""Гашение колокольчика «ждёт вашего согласования» (M-05, ревью 22.11).

Движок пишет ``signoff.awaiting_you`` в центр уведомлений, когда этап
становится активным (``engine._notify_active_stages``), с целью «предмет»
(``target_type``/``target_id`` — тип и ключ документа). Раньше его никто не
гасил: после своего решения, кворума «достаточно одного», отказа соседа или
отзыва человек продолжал видеть «ждёт вас» по документу, решать который ему
уже нечего.

Правило одно, и путь закрытия задачи ему безразличен: после перехода
уведомление о предмете гаснет у каждого, у кого не осталось открытой задачи
на АКТИВНОМ этапе процесса. Поэтому вызов стоит в конце перехода, после
уведомлений следующего этапа: их получатели как раз ждут и не трогаются,
а задачи будущих (ещё ждущих очереди) этапов уведомления пока не дали.
"""

from __future__ import annotations

from django.apps import apps as django_apps
from django.db import transaction

from apps.core.services import ServiceDisabled
from apps.signoff.models import ApprovalProcess, ApprovalTask, StageState, TaskState
from htqweb.fallback import fallback

AWAITING_EVENT = "signoff.awaiting_you"


def release(process: ApprovalProcess) -> None:
    """Погасить «ждёт вас» по предмету процесса у тех, кому ждать нечего.

    Best-effort, как и сама запись уведомления: своя точка сохранения,
    выключенный центр — молча пропускаем (уведомлений в нём тогда и не
    было), прочий сбой — ``fallback`` (решение важнее колокольчика)."""
    if not django_apps.is_installed("apps.notifications"):
        return
    from apps.notifications import interface as notifications
    from htqweb.tenancy import current_company_or_none

    still_waiting = list(ApprovalTask.objects.filter(
        stage__process=process, stage__state=StageState.ACTIVE, state=TaskState.PENDING,
    ).values_list("user_id", flat=True).distinct())
    try:
        with transaction.atomic():
            notifications.mark_read_for_target(
                event=AWAITING_EVENT, target_type=process.subject_type,
                target_id=str(process.subject_id),
                # Та же компания, что у записи (``engine._notify_center``):
                # ключи предметов у каждой схемы свои.
                company_slug=current_company_or_none(),
                exclude_recipient_ids=still_waiting)
    except ServiceDisabled:
        return
    except Exception as exc:
        fallback("signoff.awaiting_read.release_failed", None,
                 reason="«ждёт вашего согласования» не погашено", exc=exc,
                 process_id=process.pk)
