"""Правила ссылок сервера совпадают с ``notificationTargetUrl`` на фронте.

Клик в колокольчике считает путь на фронте, e-mail и Telegram — сервер
(``links.PATHS``). Расхождение даёт письмо, ведущее не туда, куда колокольчик.
Без каталога ``frontend`` (тесты в образе бэкенда) — пропуск.
"""

import re
from pathlib import Path

import pytest
from django.conf import settings

from apps.notifications.services import links

MIRROR = Path(settings.BASE_DIR).parent / "frontend" / "src" / "api" / "tasks.ts"


@pytest.mark.skipif(not MIRROR.exists(), reason="нет каталога frontend")
def test_target_types_match_the_frontend():
    text = MIRROR.read_text(encoding="utf-8")
    body = text.split("export const notificationTargetUrl", 1)[1].split("export const", 1)[0]
    assert set(re.findall(r"n\.target_type === '(\w+)'", body)) == set(links.PATHS)
