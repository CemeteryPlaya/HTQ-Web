"""«Обзор» раздела «Тендеры» (ревью 22.11, H-22): блоки по правам узлов, числа —
на выборках реестров (``services/overview.py``)."""

from __future__ import annotations

from htqweb.http import api_view

from .services import overview as service


@api_view(methods=("GET",), module="tender", level="read")
def overview(request):
    return service.overview(request)
