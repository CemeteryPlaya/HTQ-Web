/**
 * Таблица Excel: вкладки листов и таблица React из текста (спека волны 2,
 * §2.4 п.3, AC-10, AC-11, AC-12).
 *
 * Предел 5 МиБ: `XLSX.read` распаковывает и разбирает книгу целиком на
 * главном потоке. Ячейки — текст, без `sheet_to_html` и `innerHTML`. Таблица —
 * обычная `<table>`, а не kit `Table`: та на телефоне становится списком
 * карточек, а лист книги должен остаться сеткой.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { fetchBytesWithinLimit, PREVIEW_LIMITS, PreviewTooLargeError } from '@/components/files/previewKind';
import { cn } from '@/lib/utils';

import { readSheets, SHEET_MAX_COLS, SHEET_MAX_ROWS, SHEET_MAX_SHEETS, type SheetBook } from './sheetData';
import { PreviewLoading } from './TextView';

interface SheetViewProps {
  url: string;
  onFailed: () => void;
  onTooLarge: () => void;
}

export function SheetView({ url, onFailed, onTooLarge }: SheetViewProps) {
  const { t } = useTranslation();
  const [book, setBook] = useState<SheetBook | null>(null);
  const [active, setActive] = useState(0);
  const callbacks = useRef({ onFailed, onTooLarge });
  useEffect(() => {
    callbacks.current = { onFailed, onTooLarge };
  });

  useEffect(() => {
    const controller = new AbortController();
    fetchBytesWithinLimit(url, PREVIEW_LIMITS.sheet!, controller)
      .then((buf) => (controller.signal.aborted ? null : readSheets(buf)))
      .then((next) => {
        if (next && !controller.signal.aborted) setBook(next);
      })
      .catch((error: unknown) => {
        if (error instanceof PreviewTooLargeError) {
          callbacks.current.onTooLarge();
          return;
        }
        if (!controller.signal.aborted) callbacks.current.onFailed();
      });
    return () => controller.abort();
  }, [url]);

  if (!book) return <PreviewLoading />;
  const sheet = book.sheets[Math.min(active, book.sheets.length - 1)];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {book.sheets.length > 1 && (
        <div role="tablist" aria-label={t('files.preview.sheets', 'Листы')} className="flex gap-1 overflow-x-auto border-b px-2 py-1.5">
          {book.sheets.map((s, idx) => (
            <button
              key={`${s.name}-${idx}`}
              type="button"
              role="tab"
              aria-selected={idx === active}
              onClick={() => setActive(idx)}
              className={cn(
                'whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium',
                idx === active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {!sheet || sheet.rows.length === 0 ? (
          <p className="p-10 text-center text-sm text-muted-foreground">{t('files.preview.sheetEmpty', 'Лист пуст')}</p>
        ) : (
          <table className="border-collapse text-xs">
            <tbody>
              {sheet.rows.map((row, r) => (
                <tr key={r}>
                  <th scope="row" className="sticky left-0 border bg-muted px-2 py-1 text-right font-normal text-muted-foreground">
                    {r + 1}
                  </th>
                  {row.map((cell, c) => (
                    <td key={c} className="max-w-[24rem] truncate border px-2 py-1 align-top" title={cell}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(book.truncatedRows || book.truncatedCols || book.moreSheets) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
          {book.truncatedRows && (
            <span>{t('files.preview.sheetTruncatedRows', { n: SHEET_MAX_ROWS, defaultValue: 'Показаны первые {{n}} строк' })}</span>
          )}
          {book.truncatedCols && (
            <span>{t('files.preview.sheetTruncatedCols', { n: SHEET_MAX_COLS, defaultValue: 'Показаны первые {{n}} колонок' })}</span>
          )}
          {book.moreSheets && (
            <span>{t('files.preview.sheetMoreSheets', { n: SHEET_MAX_SHEETS, defaultValue: 'Показаны первые {{n}} листов' })}</span>
          )}
        </div>
      )}
    </div>
  );
}

export default SheetView;
