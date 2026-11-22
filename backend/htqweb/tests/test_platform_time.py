"""«Сегодня» людей — дата в ``PLATFORM_TIME_ZONE``, а не в UTC хранения (M-02).

С 00:00 до 05:00 по Алматы дата UTC ещё вчерашняя: приказ «с сегодня» и
приёмка «сегодня» не проходили бы.
"""

from __future__ import annotations

import datetime as dt

from django.test import override_settings
from django.utils import timezone

from htqweb.platform_time import platform_today

UTC = dt.timezone.utc


def test_small_hours_of_almaty_are_already_the_next_day():
    # 00:12 по Алматы 22.11 — в UTC ещё 21.11.
    assert platform_today(dt.datetime(2026, 11, 21, 19, 12, tzinfo=UTC)) == dt.date(2026, 11, 22)


def test_evening_utc_boundary():
    assert platform_today(dt.datetime(2026, 11, 22, 18, 59, tzinfo=UTC)) == dt.date(2026, 11, 22)
    assert platform_today(dt.datetime(2026, 11, 22, 19, 0, tzinfo=UTC)) == dt.date(2026, 11, 23)


@override_settings(PLATFORM_TIME_ZONE="UTC")
def test_zone_comes_from_settings():
    assert platform_today(dt.datetime(2026, 11, 21, 19, 12, tzinfo=UTC)) == dt.date(2026, 11, 21)


def test_default_moment_is_now(monkeypatch):
    monkeypatch.setattr(timezone, "now", lambda: dt.datetime(2026, 11, 21, 23, 0, tzinfo=UTC))
    assert platform_today() == dt.date(2026, 11, 22)
