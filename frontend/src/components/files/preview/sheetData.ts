/**
 * Разбор книги Excel для предпросмотра (спека волны 2, §2.4 п.3).
 *
 * Единственное место, где грузится SheetJS (`import('xlsx')`): модуль сам
 * подгружается лениво из `SheetView`, поэтому библиотека живёт в своём чанке
 * и в первую загрузку не попадает (§2.4 п.4, AC-18).
 *
 * Ячейки отдаются строками — показ идёт таблицей React из текста, без
 * `sheet_to_html` и `innerHTML` (AC-12).
 */

export const SHEET_MAX_SHEETS = 5;
export const SHEET_MAX_ROWS = 2000;
export const SHEET_MAX_COLS = 100;

export interface SheetTable {
  name: string;
  rows: string[][];
}

export interface SheetBook {
  sheets: SheetTable[];
  truncatedRows: boolean;
  truncatedCols: boolean;
  moreSheets: boolean;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

export async function readSheets(buf: ArrayBuffer): Promise<SheetBook> {
  const XLSX = await import('xlsx');
  // sheetRows режет вывод строк: на строку больше предела, чтобы узнать,
  // что лист обрезан.
  const book = XLSX.read(buf, {
    type: 'array',
    sheetRows: SHEET_MAX_ROWS + 1,
    cellHTML: false,
    cellFormula: false,
  });

  const names = book.SheetNames;
  let truncatedRows = false;
  let truncatedCols = false;
  const sheets: SheetTable[] = [];

  for (const name of names.slice(0, SHEET_MAX_SHEETS)) {
    const ws = book.Sheets[name];
    const raw = ws
      ? (XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' }) as unknown[][])
      : [];
    if (raw.length > SHEET_MAX_ROWS) truncatedRows = true;
    const rows = raw.slice(0, SHEET_MAX_ROWS).map((row) => {
      const cells = Array.isArray(row) ? row : [];
      if (cells.length > SHEET_MAX_COLS) truncatedCols = true;
      return cells.slice(0, SHEET_MAX_COLS).map(cellText);
    });
    sheets.push({ name, rows });
  }

  return {
    sheets,
    truncatedRows,
    truncatedCols,
    moreSheets: names.length > SHEET_MAX_SHEETS,
  };
}
