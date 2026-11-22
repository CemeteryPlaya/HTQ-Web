"""У каждого типа каталога автоматизации есть фраза на фронте (этап S5).

Конструктор (``frontend/src/features/tasks/board/automation/phrases.ts``)
строит фразы правил по своему реестру. Тип каталога без записи в реестре
конструктор не предложит, а в списке он показался бы голым ключом. Сторож
сверяет реестр с ``catalog.describe()``: триггеры правил, «триггеры» видов,
условия и действия. В образе бэкенда без каталога ``frontend`` (тесты внутри
контейнера) — пропуск, в CI репозиторий целиком. Образец —
``test_transitions_mirror.py``.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from django.conf import settings

from apps.tasks.services.automation import catalog

MIRROR = (Path(settings.BASE_DIR).parent / "frontend" / "src" / "features" / "tasks" / "board"
          / "automation" / "phrases.ts")


def _registry() -> dict[str, set[str]]:
    text = MIRROR.read_text(encoding="utf-8")
    rows = re.findall(r"\bphrase\('(trigger|kind|condition|action)', '(\w+)'", text)
    out: dict[str, set[str]] = {"trigger": set(), "kind": set(), "condition": set(), "action": set()}
    for role, type_ in rows:
        out[role].add(type_)
    return out


@pytest.mark.skipif(not MIRROR.exists(), reason="нет каталога frontend рядом с backend")
def test_every_catalog_type_has_a_frontend_phrase():
    described = catalog.describe()
    expected = {
        "trigger": {entry["type"] for entry in described["triggers"]},
        "kind": set(described["kinds"]),
        "condition": {entry["type"] for entry in described["conditions"]},
        "action": {entry["type"] for entry in described["actions"]},
    }
    assert _registry() == expected
