"""Дробная индексация рангов карточек (канбан K2.1, спека §K2.1, §5).

Чистые функции ``board_rank.between``/``spread`` — без БД. Порядок рангов —
порядок байтов (коллация ``"C"`` столбца), поэтому сравнение строк Python
здесь и есть проверка.
"""

from __future__ import annotations

import random

import pytest

from apps.tasks.services.board_rank import ALPHABET, MAX_LEN, between, spread

MIN_CHAR = ALPHABET[0]


def _valid(rank: str) -> bool:
    return bool(rank) and all(c in ALPHABET for c in rank) and not rank.endswith(MIN_CHAR)


def test_alphabet_is_in_byte_order():
    assert list(ALPHABET) == sorted(ALPHABET)
    assert len(ALPHABET) == 62
    assert MAX_LEN == 48


def test_between_open_ends():
    rank = between(None, None)
    assert _valid(rank)


@pytest.mark.parametrize("a, b", [
    (None, "V"), ("V", None), ("1", "2"), ("1", "1V"), ("A", "B"),
    ("y", "z"), ("zz", None), (None, "01"), ("0V", "1"), ("1", "10V"),
    ("abc", "abd"), ("V", "V1"),
])
def test_between_is_strictly_between(a, b):
    rank = between(a, b)
    assert _valid(rank), rank
    if a is not None:
        assert a < rank
    if b is not None:
        assert rank < b


def test_between_adjacent_characters_extends_length():
    rank = between("1", "2")
    assert "1" < rank < "2"
    assert len(rank) == 2


@pytest.mark.parametrize("a, b", [("V", "V"), ("W", "V"), ("1V", "1")])
def test_between_rejects_unordered(a, b):
    with pytest.raises(ValueError):
        between(a, b)


@pytest.mark.parametrize("bad", ["", "V0", "a-b", "Ж"])
def test_between_rejects_malformed_ranks(bad):
    with pytest.raises(ValueError):
        between(bad, None)
    with pytest.raises(ValueError):
        between(None, bad)


def test_repeated_insert_at_one_place_grows_and_keeps_order():
    left = between(None, None)
    right = between(left, None)
    ranks = [left, right]
    for _ in range(100):
        new = between(ranks[0], ranks[1])
        assert ranks[0] < new < ranks[1]
        ranks.insert(1, new)
    assert ranks == sorted(ranks)
    assert len(set(ranks)) == len(ranks)
    assert max(len(r) for r in ranks) > len(left)


def test_repeated_insert_at_head():
    ranks = [between(None, None)]
    for _ in range(100):
        new = between(None, ranks[0])
        assert _valid(new) and new < ranks[0]
        ranks.insert(0, new)
    assert ranks == sorted(ranks)


def test_spread_without_after():
    ranks = spread(10)
    assert len(ranks) == 10
    assert ranks == sorted(ranks)
    assert len(set(ranks)) == 10
    assert len({len(r) for r in ranks}) == 1
    assert all(_valid(r) for r in ranks)


@pytest.mark.parametrize("after", ["V", "z", "zzz", "0V", "1", "Az9"])
@pytest.mark.parametrize("n", [1, 2, 61, 62, 63, 500])
def test_spread_after(after, n):
    ranks = spread(n, after=after)
    assert len(ranks) == n
    assert all(after < r for r in ranks)
    assert all(a < b for a, b in zip(ranks, ranks[1:]))
    assert len({len(r) for r in ranks}) == 1
    assert all(_valid(r) for r in ranks)


def test_spread_leaves_room_between_neighbours():
    """Равномерные ранги — чтобы вставка между ними не удлиняла строку сразу."""
    ranks = spread(50)
    for a, b in zip(ranks, ranks[1:]):
        assert len(between(a, b)) <= len(a)


def test_spread_zero_is_empty():
    assert spread(0) == []
    assert spread(0, after="V") == []


def test_spread_rejects_malformed_after():
    with pytest.raises(ValueError):
        spread(3, after="V0")


def test_property_random_inserts():
    """500 вставок в случайные места: порядок строгий, все ранги корректны."""
    rnd = random.Random(20261027)
    ranks: list[str] = []
    for _ in range(500):
        i = rnd.randint(0, len(ranks))
        a = ranks[i - 1] if i > 0 else None
        b = ranks[i] if i < len(ranks) else None
        new = between(a, b)
        assert _valid(new)
        assert (a is None or a < new) and (b is None or new < b)
        ranks.insert(i, new)
    assert ranks == sorted(ranks)
    assert len(set(ranks)) == len(ranks)
    # случайные места не дают линейного роста длины
    assert max(len(r) for r in ranks) <= 12
