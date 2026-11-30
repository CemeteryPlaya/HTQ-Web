/**
 * Разбор книги для предпросмотра на настоящем SheetJS (спека волны 2, §2.4 п.3, AC-11).
 * Книги маленькие: ни в одной нет больше ~10 000 ячеек.
 */
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';

import { readSheets } from '@/components/files/preview/sheetData';

function grid(rows: number, cols: number): string[][] {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => `r${r}c${c}`),
  );
}

function book(sheets: Record<string, string[][]>): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  for (const [name, data] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), name);
  }
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return out;
}

describe('readSheets', () => {
  it('(а) 2001×3 → 2000 строк, truncatedRows', async () => {
    const result = await readSheets(book({ A: grid(2001, 3) }));
    expect(result.sheets).toHaveLength(1);
    expect(result.sheets[0].rows).toHaveLength(2000);
    expect(result.truncatedRows).toBe(true);
    expect(result.truncatedCols).toBe(false);
  });

  it('(б) 2000×3 — без обрезки строк', async () => {
    const result = await readSheets(book({ A: grid(2000, 3) }));
    expect(result.sheets[0].rows).toHaveLength(2000);
    expect(result.truncatedRows).toBe(false);
  });

  it('(в) 5×101 → 100 колонок, truncatedCols', async () => {
    const result = await readSheets(book({ A: grid(5, 101) }));
    expect(result.sheets[0].rows).toHaveLength(5);
    expect(result.sheets[0].rows.every((row) => row.length === 100)).toBe(true);
    expect(result.truncatedCols).toBe(true);
    expect(result.truncatedRows).toBe(false);
  });

  it('(г) 7 листов → 5, moreSheets', async () => {
    const sheets: Record<string, string[][]> = {};
    for (let i = 1; i <= 7; i += 1) sheets[`Лист${i}`] = grid(2, 2);
    const result = await readSheets(book(sheets));
    expect(result.sheets.map((s) => s.name)).toEqual(['Лист1', 'Лист2', 'Лист3', 'Лист4', 'Лист5']);
    expect(result.moreSheets).toBe(true);
  });

  it('(д) 3×3 — без признаков обрезки, ячейки строками', async () => {
    const result = await readSheets(book({ A: [['a', 'b', 'c'], ['1', '2', '3'], ['<img src=x onerror=alert(1)>', '', 'z']] }));
    expect(result).toMatchObject({ truncatedRows: false, truncatedCols: false, moreSheets: false });
    expect(result.sheets[0].rows[2][0]).toBe('<img src=x onerror=alert(1)>');
  });
});
