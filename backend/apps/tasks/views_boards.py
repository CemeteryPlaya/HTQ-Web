"""HTTP-ручки досок задач — ``/api/tasks/v1/boards/*``, ``tasks/<id>/move`` и
``tasks/<id>/seen`` (канбан, этап 2).

Спека этапа 2 §K2.2, S2-25: все ручки этапа — в паре ``urls_boards.py`` /
``views_boards.py`` (сторож гейта ``apps/access/tests/test_gate.py``
сопоставляет маршруты с вьюхами по имени файла). Вьюхи тонкие: разбор
фильтров, ``TaskScope`` запроса, сервис ``board_service``.

Владелец личной доски — только ``token.user_id``: параметров пути у неё нет,
лишние параметры запроса (``user_id``, ``board_id``…) не читаются (мастер-план
§5.4).
"""

from __future__ import annotations

from django.http import HttpResponse

from htqweb.http import api_view, json_error

from . import schemas
from .models import BoardKind
from .services import board_move
from .services import board_service
from .services import task_scope
from .services import task_service
from .views import _ParamError, _int_param, _str_param


def _enum_param(request, name: str, allowed: tuple[str, ...]):
    value = _str_param(request, name)
    if value is not None and value not in allowed:
        raise _ParamError(json_error(f"{name} must be one of: {', '.join(allowed)}", 422))
    return value


def _filters(request, *, personal: bool) -> board_service.Filters:
    """Фильтры доски (§K2.2); плохое значение — 422, как у списка задач.
    ``role`` и ``new`` — только у личной доски, у остальных не читаются."""
    values = {
        "q": _str_param(request, "q"),
        "label": _int_param(request, "label"),
        "member": _int_param(request, "member"),
        "due": _enum_param(request, "due", board_service.DUE_VALUES),
        "done_days": _int_param(request, "done_days", board_service.DEFAULT_DONE_DAYS,
                                minimum=0, maximum=board_service.MAX_DONE_DAYS),
    }
    if personal:
        values["role"] = _enum_param(request, "role", board_service.ROLES)
        values["new"] = _enum_param(request, "new", ("0", "1")) == "1"
    return board_service.Filters(**values)


def _board(request, kind: str, board_id: int | None):
    # Доска — до фильтров: выключенный ``hr`` даёт 503 раньше любых 404/422
    # (спека §1), а невидимая доска — 404 и при кривых фильтрах.
    scope = task_scope.for_request(request)
    board = board_service.resolve_board(kind, board_id, scope)
    try:
        filters = _filters(request, personal=kind == BoardKind.PERSONAL)
    except _ParamError as exc:
        return exc.response
    return schemas.BoardOut.model_validate(board_service.build_board(board, scope, filters))


@api_view(methods=("GET",), module="tasks", level="read")
def boards_list(request):
    return schemas.BoardsListOut.model_validate(
        board_service.list_boards(task_scope.for_request(request)))


@api_view(methods=("GET",), module="tasks", level="read")
def personal_board(request):
    return _board(request, BoardKind.PERSONAL, None)


@api_view(methods=("GET",), module="tasks", level="read")
def department_board(request, department_id: int):
    return _board(request, BoardKind.DEPARTMENT, department_id)


@api_view(methods=("GET",), module="tasks", level="read")
def project_board(request, project_id: int):
    return _board(request, BoardKind.PROJECT, project_id)


@api_view(methods=("GET",), module="tasks", level="read")
def personal_summary(request):
    """Сводка личной доски для профиля (спека §K2.5): владелец — только
    токен, параметры запроса не читаются."""
    return schemas.PersonalSummaryOut.model_validate(
        board_service.personal_summary(task_scope.for_request(request)))


@api_view(methods=("POST",), status=204, module="tasks", level="read")
def task_seen(request, task_id: int):
    """Отметка «просмотрено» своей строки исполнителя (§K2.5, S2-17): гейт
    ``read`` — это не правка задачи. Ответ — 204 всегда, когда задача видна."""
    task_service.mark_seen(task_id, request)
    return HttpResponse(status=204)


@api_view(methods=("POST",), body=schemas.MoveIn, module="tasks", level="write")
def task_move(request, task_id: int, data: schemas.MoveIn):
    """Перестановка карточки и перенос между колонками (спека §K2.3): доска,
    задача и права — в ``board_move``; ответ — карточка доски."""
    return schemas.BoardCardOut.model_validate(board_move.move(task_id, request, data))
