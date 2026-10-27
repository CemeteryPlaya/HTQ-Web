"""Порядок карточек на досках: дробная индексация и ранги (канбан K2.1).

Спека этапа 2 §K2.1, решения S2-01, S2-02, S2-04, S2-19, S2-23. Ранг —
строка из алфавита base-62 ``0-9A-Za-z``; порядок символов алфавита совпадает
с порядком байтов, поэтому сравнение строк Python, коллация ``"C"`` столбца
``BoardCardRank.rank`` и порядок дробей base-62 — одно и то же. Ранг никогда
не оканчивается минимальным символом: между ``"A"`` и ``"A0"`` нет ни одной
строки, и вставка между ними была бы невозможна.

Чистые функции (``between``, ``spread``) БД не трогают. Операции над рангами
доски (``column_order`` … ``place``) зовутся только под ``lock_board`` — порядок
замков «доска → задача» (S2-04).
"""

from __future__ import annotations

from datetime import timedelta

from django.db import connection, transaction
from django.db.models import CharField, F, OuterRef, Q, Subquery
from django.db.models.functions import Collate
from django.utils import timezone

from htqweb.tenancy.context import current_company_or_none, schema_for

from ..models import BoardCardRank, BoardKind, TERMINAL_STATUSES, Task

ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
BASE = len(ALPHABET)
_DIGIT = {c: i for i, c in enumerate(ALPHABET)}

#: Ранг длиннее — повод перебалансировать колонку (столбец — 64 символа).
MAX_LEN = 48

#: Окно «Готово»/«Отменено» для записи порядка (S2-02, K-26).
DONE_WINDOW_DAYS = 30

#: Пространство advisory-замков досок — «KANB». Двухаргументная форма не
#: совпадает с одноаргументными ключами ``migrate_companies`` и сводок холдинга.
LOCK_NAMESPACE = 0x4B414E42


def _check(rank: str) -> None:
    if not rank or any(c not in _DIGIT for c in rank) or rank[-1] == ALPHABET[0]:
        raise ValueError(f"некорректный ранг: {rank!r}")


def _midpoint(a: str, b: str | None) -> str:
    """Строка строго между дробями ``0.a`` и ``0.b`` (``None`` — единица)."""
    if b is not None:
        n = 0
        while n < len(b) and (a[n] if n < len(a) else ALPHABET[0]) == b[n]:
            n += 1
        if n:
            return b[:n] + _midpoint(a[n:], b[n:])
    low = _DIGIT[a[0]] if a else 0
    high = _DIGIT[b[0]] if b is not None else BASE
    if high - low > 1:
        return ALPHABET[(low + high) // 2]
    # первые цифры соседние: короче всего — первая цифра ``b``, если ``b``
    # длиннее; иначе — цифра ``a`` и середина между остатком ``a`` и единицей
    if b is not None and len(b) > 1:
        return b[:1]
    return ALPHABET[low] + _midpoint(a[1:], None)


def between(a: str | None, b: str | None) -> str:
    """Ранг строго между ``a`` и ``b``; ``None`` — край колонки.

    ``a >= b`` и ранги вне алфавита — ``ValueError``.
    """
    if a is not None:
        _check(a)
    if b is not None:
        _check(b)
    if a is not None and b is not None and a >= b:
        raise ValueError(f"ранги не по порядку: {a!r} >= {b!r}")
    return _midpoint(a or "", b)


def _encode(value: int, width: int) -> str:
    digits = []
    for _ in range(width):
        value, digit = divmod(value, BASE)
        digits.append(ALPHABET[digit])
    return "".join(reversed(digits))


def _decode(rank: str) -> int:
    value = 0
    for c in rank:
        value = value * BASE + _DIGIT[c]
    return value


def spread(n: int, after: str | None = None) -> list[str]:
    """``n`` строго возрастающих рангов одной длины, все больше ``after``.

    Шаг между соседями — не меньше ``BASE``, чтобы следующая вставка между
    ними обходилась без удлинения строки. Длина — наименьшая, при которой
    такой шаг помещается после ``after``.
    """
    if n <= 0:
        return []
    if after is not None:
        _check(after)
    width = len(after) if after else 1
    while True:
        low = _decode(after.ljust(width, ALPHABET[0])) if after else 0
        step = (BASE ** width - low) // (n + 1)
        if step >= BASE:
            break
        width += 1
    ranks = []
    for i in range(1, n + 1):
        value = low + i * step
        if value % BASE == 0:      # не оканчиваться минимальным символом
            value += 1
        ranks.append(_encode(value, width))
    return ranks


# ── ранги доски в БД ────────────────────────────────────────────────────────

def _require_atomic(name: str) -> None:
    """Замок доски живёт до конца транзакции: вне неё он ничего не держит,
    а запись рангов без замка гонится с соседним ``move``."""
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError(f"{name} зовётся только внутри транзакции под lock_board")


def lock_board(kind: str, board_id: int) -> None:
    """Замок записи порядка доски до конца транзакции (S2-04).

    Ключ — схема компании, вид и id доски: доски разных компаний и разных
    видов с одним id не мешают друг другу.
    """
    _require_atomic("lock_board")
    company = current_company_or_none()
    schema = schema_for(company) if company else "public"
    key = f"{schema}:{BoardKind(kind).value}:{int(board_id)}"
    with connection.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))",
                    [LOCK_NAMESPACE, key])


def column_order(kind: str, board_id: int, status: str,
                 base_q: Q) -> list[tuple[int, str | None]]:
    """Полный порядок колонки доски: ``[(task_id, ранг или None)]`` (S2-01).

    Без учёта видимости вызывающего: ``base_q`` — набор карточек доски,
    сверху — только живые задачи статуса колонки и окно ``DONE_WINDOW_DAYS``
    у «Готово»/«Отменено».
    """
    rank = (BoardCardRank.objects
            .filter(board_kind=kind, board_id=board_id, task=OuterRef("pk"))
            .values("rank")[:1])
    qs = Task.objects.filter(base_q, is_deleted=False, status=status)
    if status in TERMINAL_STATUSES:
        qs = qs.filter(completed_at__gte=timezone.now() - timedelta(days=DONE_WINDOW_DAYS))
    qs = (qs.annotate(card_rank=Collate(Subquery(rank, output_field=CharField()), "C"))
          .order_by(F("card_rank").asc(nulls_last=True), "-created_at", "-id"))
    return list(qs.values_list("pk", "card_rank"))


def _upsert(kind: str, board_id: int, pairs: list[tuple[int, str]]) -> None:
    _require_atomic("запись ранга")
    BoardCardRank.objects.bulk_create(
        [BoardCardRank(board_kind=kind, board_id=board_id, task_id=task_id, rank=rank)
         for task_id, rank in pairs],
        update_conflicts=True,
        unique_fields=["board_kind", "board_id", "task"],
        update_fields=["rank", "updated_at"],
    )


def materialize_through(kind: str, board_id: int, order: list[tuple[int, str | None]],
                        upto_index: int) -> list[tuple[int, str | None]]:
    """Ранги неранжированной части колонки — с её начала по ``upto_index``
    включительно (S2-02); ниже строки не появляются. Возвращает новый порядок.
    """
    _require_atomic("materialize_through")
    first = next((i for i, (_, rank) in enumerate(order) if rank is None), len(order))
    upto = min(upto_index, len(order) - 1)
    if upto < first:
        return list(order)
    after = order[first - 1][1] if first else None
    ranked = [(task_id, rank) for (task_id, _), rank
              in zip(order[first:upto + 1], spread(upto - first + 1, after=after))]
    BoardCardRank.objects.bulk_create(
        [BoardCardRank(board_kind=kind, board_id=board_id, task_id=task_id, rank=rank)
         for task_id, rank in ranked],
        ignore_conflicts=True,
    )
    return list(order[:first]) + ranked + list(order[upto + 1:])


def rebalance(kind: str, board_id: int,
              order: list[tuple[int, str | None]]) -> list[tuple[int, str]]:
    """Равномерные ранги всем карточкам ``order`` в его порядке (S2-23).

    Зовётся, когда ранги соседей равны или новый ранг длиннее ``MAX_LEN``.
    Ранг получает каждая карточка ``order`` — вызывающий передаёт ту часть
    колонки, которую нужно выровнять.
    """
    ranked = [(task_id, rank) for (task_id, _), rank in zip(order, spread(len(order)))]
    if ranked:
        _upsert(kind, board_id, ranked)
    return ranked


def place(kind: str, board_id: int, task_id: int, rank: str) -> None:
    """Поставить карточку на ранг: вставка или перезапись строки."""
    _check(rank)
    _upsert(kind, board_id, [(task_id, rank)])
