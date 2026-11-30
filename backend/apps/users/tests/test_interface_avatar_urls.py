"""``users.interface.avatar_urls`` — сохранённые аватары учёток для карточки
человека (волна 1 доработок, п.10): как есть, без пустых, одной выборкой."""

import pytest

from apps.users import interface
from apps.users.models import User

pytestmark = pytest.mark.django_db

CANONICAL = "/api/media/v1/files/11111111-2222-3333-4444-555555555555"
LEGACY = "https://i.pravatar.cc/150?u=old"


def _user(username, avatar_url):
    return User.objects.create(username=username, email=f"{username}@htq.test",
                               password="x", avatar_url=avatar_url)


def test_avatar_urls_skips_empty():
    canonical = _user("av-canonical", CANONICAL)
    legacy = _user("av-legacy", LEGACY)
    empty = _user("av-empty", "")
    none = _user("av-none", None)

    assert interface.avatar_urls([canonical.pk, legacy.pk, empty.pk, none.pk, 999_999]) == {
        canonical.pk: CANONICAL,
        legacy.pk: LEGACY,
    }


def test_avatar_urls_single_query(django_assert_num_queries):
    users = [_user(f"av-{n}", CANONICAL) for n in range(3)]
    interface.avatar_urls([users[0].pk])    # прогрев кэша ServiceStatus «users»

    with django_assert_num_queries(1):
        urls = interface.avatar_urls([u.pk for u in users])
    assert set(urls) == {u.pk for u in users}
