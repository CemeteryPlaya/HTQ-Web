import * as React from "react";

import { cn } from "@/lib/utils";

/** Сколько колонок таблица может иметь, чтобы на телефоне стать списком. Меньше
 * трёх — и так помещается; больше девяти — это сетка (табель, календарь),
 * в списке она превратилась бы в бесконечную ленту. */
const STACK_MIN_COLUMNS = 3;
const STACK_MAX_COLUMNS = 9;

/** Короткое значение, которое нельзя рвать переносом: телефон, дата, сумма. */
const NOWRAP_VALUE =
  /^(?:\+?\d[\d\s()-]{6,}|\d{2}\.\d{2}\.\d{2,4}(?:,?\s*\d{1,2}:\d{2}(?::\d{2})?)?|-?[\d\s]+(?:[.,]\d{1,2})?\s*(?:₸|KZT|USD|EUR|RUB|\$|€|₽|%)?)$/;

/** Колонка кнопок: подпись «Действия» над кнопками ничего не добавляет. */
const ACTIONS_LABEL = /^(?:действия|actions|решение)$/i;

/** Подписи колонок для режима «список на телефоне» (аудит 29.11.2026, mb-04).
 *
 * Ячейка получает `data-label` — название своей колонки, первая непустая
 * ячейка строки — `data-primary` (крупно, без подписи). Короткие телефоны,
 * даты и суммы — `data-nowrap` (st-07). Вид — в src/index.css; сам режим
 * включается только в спокойном виде и только до `sm`. */
function labelTable(table: HTMLTableElement): void {
  const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
  const labels: string[] = [];
  if (headRow) {
    for (const cell of Array.from(headRow.cells)) {
      const text = (cell.textContent ?? "").replace(/\s+/g, " ").trim();
      for (let i = 0; i < Math.max(1, cell.colSpan); i += 1) labels.push(text);
    }
  }
  const stack = labels.length >= STACK_MIN_COLUMNS && labels.length <= STACK_MAX_COLUMNS;
  table.dataset.stack = stack ? "on" : "off";
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      let column = 0;
      let primary = false;
      for (const cell of Array.from(row.cells)) {
        const text = (cell.textContent ?? "").trim();
        const label = labels[column] ?? "";
        if (stack && label && !ACTIONS_LABEL.test(label)) cell.dataset.label = label;
        else delete cell.dataset.label;
        const isPrimary = stack && !primary && text !== "" && !cell.querySelector('[role="checkbox"], input[type="checkbox"]');
        if (isPrimary) {
          cell.dataset.primary = "";
          primary = true;
        } else {
          delete cell.dataset.primary;
        }
        if (text.length > 0 && text.length <= 24 && NOWRAP_VALUE.test(text)) cell.dataset.nowrap = "";
        else delete cell.dataset.nowrap;
        column += Math.max(1, cell.colSpan);
      }
    }
  }
}

interface TableProps extends React.HTMLAttributes<HTMLTableElement> {
  /** `false` — не превращать таблицу в список на телефоне (сетка, матрица). */
  stack?: boolean;
  /** Ref на внутреннюю обёртку прокрутки (`div.overflow-auto`) — для верхней
   * полосы прокрутки `TopScrollbar` (`dual-scroll.tsx`). Объект или callback. */
  containerRef?: React.Ref<HTMLDivElement>;
}

const Table = React.forwardRef<HTMLTableElement, TableProps>(({ className, stack = true, containerRef, ...props }, ref) => {
  const innerRef = React.useRef<HTMLTableElement | null>(null);
  const setRef = React.useCallback(
    (node: HTMLTableElement | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  React.useEffect(() => {
    const table = innerRef.current;
    if (!table) return undefined;
    if (!stack) {
      table.dataset.stack = "off";
      return undefined;
    }
    let frame = 0;
    const relabel = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => labelTable(table));
    };
    labelTable(table);
    // Строки приходят после загрузки и меняются фильтрами — подписи догоняют их.
    // Свои атрибуты наблюдатель не видит (attributes: false), цикла нет.
    const observer = new MutationObserver(relabel);
    observer.observe(table, { childList: true, subtree: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [stack]);

  return (
    <div ref={containerRef} className="relative w-full overflow-auto">
      <table ref={setRef} className={cn("w-full caption-bottom text-sm", className)} {...props} />
    </div>
  );
});
Table.displayName = "Table";

const TableHeader = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => <thead ref={ref} className={cn("[&_tr]:border-b", className)} {...props} />,
);
TableHeader.displayName = "TableHeader";

const TableBody = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <tbody ref={ref} className={cn("[&_tr:last-child]:border-0", className)} {...props} />
  ),
);
TableBody.displayName = "TableBody";

const TableFooter = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <tfoot ref={ref} className={cn("border-t bg-muted/50 font-medium [&>tr]:last:border-b-0", className)} {...props} />
  ),
);
TableFooter.displayName = "TableFooter";

const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => (
    <tr
      ref={ref}
      className={cn("border-b transition-colors data-[state=selected]:bg-muted hover:bg-muted/50", className)}
      {...props}
    />
  ),
);
TableRow.displayName = "TableRow";

const TableHead = React.forwardRef<HTMLTableCellElement, React.ThHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <th
      ref={ref}
      className={cn(
        "h-12 px-4 text-left align-middle font-medium text-muted-foreground [&:has([role=checkbox])]:pr-0 calm:h-10 calm:text-xs",
        className,
      )}
      {...props}
    />
  ),
);
TableHead.displayName = "TableHead";

const TableCell = React.forwardRef<HTMLTableCellElement, React.TdHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <td ref={ref} className={cn("p-4 align-middle [&:has([role=checkbox])]:pr-0", className)} {...props} />
  ),
);
TableCell.displayName = "TableCell";

const TableCaption = React.forwardRef<HTMLTableCaptionElement, React.HTMLAttributes<HTMLTableCaptionElement>>(
  ({ className, ...props }, ref) => (
    <caption ref={ref} className={cn("mt-4 text-sm text-muted-foreground", className)} {...props} />
  ),
);
TableCaption.displayName = "TableCaption";

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
