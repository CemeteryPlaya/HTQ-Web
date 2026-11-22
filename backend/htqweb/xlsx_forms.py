"""Оформленные листы xlsx для печати: строки во всю ширину и таблица.

Общий помощник выгрузок, которые человек печатает и подписывает: бланки
личного дела (обложка, опись, лист-заверитель, журнал учёта дел —
``apps/hr/personnel_file/exports.py``), реестры кадровых документов и журналы
регистрации (``apps/hr/services/hr_docs_export.py``), реестр «Начислений»
(``apps/payroll/services/export.py``). Живёт в ``htqweb``, а не в аппке:
соседу импортировать чужую аппку нельзя (сторож изоляции).

Обычный, а не потоковый лист: нужны объединённые ячейки, рамки и ширины
колонок. Текст пишется через ``htqweb.xlsx_safe.safe_set`` — строка с «=»
не станет формулой у читателя файла.
"""

from __future__ import annotations

import io
import math
from datetime import datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.http import HttpResponse
from django.utils import timezone
from django.utils.http import content_disposition_header
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, Side
from openpyxl.utils import get_column_letter

from htqweb.xlsx_safe import safe_set

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FONT = "Times New Roman"
#: Денежный формат ячейки: разряды пробелами, две цифры после запятой.
MONEY = "#,##0.00"
_THIN = Side(style="thin", color="000000")
_BOX = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)


def now_local() -> datetime:
    """Сейчас — в поясе людей платформы (``PLATFORM_TIME_ZONE``, Алматы).

    Время на бланке читает человек, поэтому оно не в поясе хранения
    (``TIME_ZONE`` = UTC): «Сформирован 14:43» при 19:43 в офисе сбивал бы
    с толку. Даты документов это не трогает — они по-прежнему
    ``timezone.localdate()``, как во всём ``hr``."""
    return timezone.now().astimezone(ZoneInfo(settings.PLATFORM_TIME_ZONE))


def stamp() -> str:
    """«21.11.2026 19:43» — строка «Сформирован …» бланка."""
    return f"{now_local():%d.%m.%Y %H:%M}"


class Form:
    """Лист A4: строки во всю ширину (объединённые ячейки) и таблица."""

    def __init__(self, title: str, widths: list[int], *, landscape: bool = False) -> None:
        self.book = Workbook()
        self.ws = self.book.active
        self.ws.title = title[:31]
        self.widths = widths
        for index, width in enumerate(widths, start=1):
            self.ws.column_dimensions[get_column_letter(index)].width = width
        setup = self.ws.page_setup
        setup.paperSize = self.ws.PAPERSIZE_A4
        setup.orientation = "landscape" if landscape else "portrait"
        setup.fitToWidth = 1
        setup.fitToHeight = 0
        self.ws.sheet_properties.pageSetUpPr.fitToPage = True
        self.row = 0

    def line(self, value: str = "", *, bold: bool = False, size: int = 12,
             align: str = "left", italic: bool = False) -> None:
        self.row += 1
        cell = self.ws.cell(row=self.row, column=1)
        safe_set(cell, value)
        cell.font = Font(name=FONT, size=size, bold=bold, italic=italic)
        cell.alignment = Alignment(horizontal=align, vertical="center", wrap_text=True)
        if len(self.widths) > 1:
            self.ws.merge_cells(start_row=self.row, start_column=1,
                                end_row=self.row, end_column=len(self.widths))
        # Высоту объединённой строки Excel сам не подбирает — оценка по длине.
        per_line = max(sum(self.widths) * 12 // max(size, 1) - 2, 10)
        lines = max(1, math.ceil(len(value) / per_line))
        self.ws.row_dimensions[self.row].height = round(size * 1.45 * lines, 1)

    def table(self, values: list, *, header: bool = False,
              aligns: tuple[str, ...] | None = None,
              formats: tuple[str | None, ...] | None = None,
              bold: bool = False) -> None:
        """Строка таблицы с рамкой. ``formats`` — формат числа по колонкам
        (``MONEY`` у сумм), ``None`` — без формата."""
        self.row += 1
        for col, value in enumerate(values, start=1):
            cell = self.ws.cell(row=self.row, column=col)
            safe_set(cell, value)
            cell.font = Font(name=FONT, size=11, bold=header or bold)
            align = "center" if header or aligns is None else aligns[col - 1]
            cell.alignment = Alignment(horizontal=align, vertical="center" if header else "top",
                                       wrap_text=True)
            cell.border = _BOX
            if formats and not header and formats[col - 1]:
                cell.number_format = formats[col - 1]

    def response(self, filename: str) -> HttpResponse:
        buffer = io.BytesIO()
        self.book.save(buffer)
        response = HttpResponse(buffer.getvalue(), content_type=XLSX)
        response["Content-Disposition"] = content_disposition_header(True, filename)
        return response
