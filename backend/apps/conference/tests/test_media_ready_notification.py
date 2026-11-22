"""Организатор узнаёт, что запись и протокол встречи готовы (H-17).

Без уведомления результат сборки и распознавания лежал на карточке встречи,
о которой никто не вспоминал: интерфейс обещал «несколько минут», а потом
молчал. Уведомление — через центр (``notifications.interface.notify``),
ссылка — карточка встречи.
"""

from __future__ import annotations

import pytest

from apps.conference import tasks
from apps.conference.models import (
    ConferenceParticipant,
    ConferenceRecording,
    RecordingKind,
    RecordingState,
    TranscriptState,
)
from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db


class _FakePath:
    def __init__(self, name: str) -> None:
        self.name = name

    def exists(self) -> bool:
        return True


@pytest.fixture
def pending_session(session):
    session.transcript_state = TranscriptState.PENDING
    session.save(update_fields=["transcript_state"])
    return session


def _with_one_track(session, monkeypatch, pieces):
    participant = ConferenceParticipant.objects.create(
        session=session, display_name="Иванов", peer_id="p1",
        joined_at=session.started_at)
    ConferenceRecording.objects.create(
        session=session, kind=RecordingKind.PEER_AUDIO, participant=participant,
        storage_path="audio-p1.mkv")
    monkeypatch.setattr(
        "apps.conference.services.transcript_service.transcribe_track",
        lambda path, *, offset_ms=0: pieces)
    monkeypatch.setattr(tasks.compose_service, "raw_path",
                        lambda s, r: _FakePath(r.storage_path))
    monkeypatch.setattr(tasks, "_drop_raw_dir", lambda s: None)


def _notifications(session):
    return list(Notification.objects.filter(
        target_type="conference_session", target_id=str(session.pk)))


def test_organiser_is_notified_with_link_to_meeting_card(pending_session, organiser,
                                                          attendee, monkeypatch):
    _with_one_track(pending_session, monkeypatch, [
        {"start_ms": 0, "end_ms": 1000, "text": "раз", "confidence": None}])

    tasks.transcribe_session(pending_session.pk)

    (row,) = _notifications(pending_session)
    assert row.recipient_id == organiser.pk  # только организатор
    assert row.event == tasks.EVENT_MEDIA_READY
    assert row.title == "Запись и протокол встречи «Планёрка» готовы"
    assert row.url == f"/conference/history/{pending_session.pk}"
    assert row.company_slug == ""


def test_rerun_does_not_notify_twice(pending_session, monkeypatch):
    _with_one_track(pending_session, monkeypatch, [
        {"start_ms": 0, "end_ms": 1000, "text": "раз", "confidence": None}])

    tasks.transcribe_session(pending_session.pk)
    pending_session.transcript_state = TranscriptState.PENDING
    pending_session.save(update_fields=["transcript_state"])
    tasks.transcribe_session(pending_session.pk)

    assert len(_notifications(pending_session)) == 1


def test_video_without_sound_still_notifies_about_recording(pending_session, monkeypatch):
    monkeypatch.setattr(tasks, "_drop_raw_dir", lambda s: None)

    tasks.transcribe_session(pending_session.pk)

    (row,) = _notifications(pending_session)
    assert row.title == "Запись встречи «Планёрка» готова"


def test_minutes_only_when_video_failed(pending_session, monkeypatch):
    pending_session.recording_state = RecordingState.FAILED
    pending_session.save(update_fields=["recording_state"])
    _with_one_track(pending_session, monkeypatch, [
        {"start_ms": 0, "end_ms": 1000, "text": "раз", "confidence": None}])

    tasks.transcribe_session(pending_session.pk)

    (row,) = _notifications(pending_session)
    assert row.title == "Протокол встречи «Планёрка» готов"


def test_nothing_ready_means_no_notification(pending_session, monkeypatch):
    pending_session.recording_state = RecordingState.FAILED
    pending_session.save(update_fields=["recording_state"])
    monkeypatch.setattr(tasks, "_drop_raw_dir", lambda s: None)

    tasks.transcribe_session(pending_session.pk)

    assert _notifications(pending_session) == []
