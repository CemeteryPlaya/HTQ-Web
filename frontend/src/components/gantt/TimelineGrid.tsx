/* ------------------------------------------------------------------ */
/*  Общий каркас шкалы времени для диаграмм Ганта (волна 3, п.18).     */
/*                                                                    */
/*  `buildTimeline` — модель шкалы, `spanPercent` — положение отрезка  */
/*  в процентах, `TimelineGrid` — рамка прокрутки с верхней полосой,   */
/*  шапка делений, колонка подписей, группы и строки. Формулы          */
/*  перенесены из `ResourceGantt` без изменений: его вид закрепляет    */
/*  `components/tasks/__tests__/ResourceGanttGeometry.test.tsx`.       */
/* ------------------------------------------------------------------ */
import React, { useState } from 'react';
import {
  addDays, addMonths, differenceInCalendarDays, isValid, parseISO, startOfMonth,
} from 'date-fns';

import { TopScrollbar } from '@/components/ui/dual-scroll';
import { cn } from '@/lib/utils';

export interface TimelineTick {
  /** Первое число месяца. */
  date: Date;
  /** Положение от начала шкалы, %. */
  left: number;
}

export interface TimelineModel {
  start: Date;
  /** Дней в окне; правый край (`rangeTo`) исключён. */
  totalDays: number;
  /** Деления месяцев, включая месяц, начинающийся ровно на правом краю (`left = 100`). */
  ticks: TimelineTick[];
  todayLeft: number | null;
  pxPerDay: number;
  timelineWidth: number;
}

function parseDate(s?: string | null): Date | null {
  if (!s) return null;
  const d = parseISO(s);
  return isValid(d) ? d : null;
}

const clamp = (v: number) => Math.max(0, Math.min(100, v));

/** Модель шкалы окна `[rangeFrom, rangeTo)` (даты `ГГГГ-ММ-ДД`). */
export function buildTimeline(rangeFrom: string, rangeTo: string): TimelineModel {
  const start = parseDate(rangeFrom) ?? new Date();
  let end = parseDate(rangeTo) ?? addDays(start, 30);
  if (differenceInCalendarDays(end, start) < 1) end = addDays(start, 1);
  const totalDays = Math.max(1, differenceInCalendarDays(end, start));

  const ticks: TimelineTick[] = [];
  for (let m = startOfMonth(start); m <= end; m = addMonths(m, 1)) {
    const offset = differenceInCalendarDays(m, start);
    if (offset < 0 || offset > totalDays) continue;
    ticks.push({ date: m, left: (offset / totalDays) * 100 });
  }

  const todayOffset = differenceInCalendarDays(new Date(), start);
  const todayLeft = todayOffset >= 0 && todayOffset <= totalDays ? (todayOffset / totalDays) * 100 : null;

  const pxPerDay = totalDays <= 31 ? 26 : totalDays <= 92 ? 12 : totalDays <= 366 ? 5 : 2;
  const timelineWidth = Math.max(560, Math.round(totalDays * pxPerDay));

  return { start, totalDays, ticks, todayLeft, pxPerDay, timelineWidth };
}

/**
 * Отрезок `[from, toExclusive)` в процентах шкалы. `width` считается от
 * правого края (`max(1, …)` — отрезок целиком до шкалы остаётся полоской у
 * левого края) и не меньше 0.6.
 */
export function spanPercent(model: TimelineModel, from: Date, toExclusive: Date): { left: number; width: number } {
  const { start, totalDays } = model;
  const left = clamp((differenceInCalendarDays(from, start) / totalDays) * 100);
  const rawW = (Math.max(1, differenceInCalendarDays(toExclusive, start)) / totalDays) * 100;
  const width = Math.max(clamp(rawW) - left, 0.6);
  return { left, width };
}

export interface TimelineRow {
  key: string;
  label: React.ReactNode;
}

export interface TimelineGroup {
  key: string;
  /** Заголовок группы; `undefined` — без заголовка. */
  header?: React.ReactNode;
  rows: TimelineRow[];
}

/** Отметка отрезка: клик по нему не считается кликом по пустому месту. */
export const TIMELINE_BAR_ATTR = 'data-timeline-bar';

interface Props {
  model: TimelineModel;
  labelWidth: number;
  /** Заголовок колонки подписей. */
  labelHeader: React.ReactNode;
  /** Подписанные деления шапки. */
  ticks: { left: number; label: React.ReactNode }[];
  groups: TimelineGroup[];
  /** Содержимое дорожки строки (отрезки). */
  renderTrack: (row: TimelineRow) => React.ReactNode;
  /** Фоновый слой на всю высоту строк, под дорожками; не ловит клики. */
  background?: React.ReactNode;
  /** Клик по пустому месту дорожки: строка и день под курсором. */
  onTrackClick?: (rowKey: string, day: Date) => void;
  groupHeaderClassName?: string;
}

const GROUP_HEADER = 'flex items-center gap-2 border-b bg-muted/60 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-foreground';

export function TimelineGrid({
  model, labelWidth, labelHeader, ticks, groups, renderTrack, background, onTrackClick,
  groupHeaderClassName = GROUP_HEADER,
}: Props) {
  // Callback-ref контейнера прокрутки для верхней полосы.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const { totalDays, todayLeft, timelineWidth, start } = model;

  const trackClick = (rowKey: string) => (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onTrackClick) return;
    if ((e.target as HTMLElement).closest(`[${TIMELINE_BAR_ATTR}]`)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = e.clientX - rect.left;
    const index = Math.min(totalDays - 1, Math.max(0, Math.floor((x / rect.width) * totalDays)));
    onTrackClick(rowKey, addDays(start, index));
  };

  const rows = groups.map((group) => group.rows.map((row, i) => (
    <div key={row.key}>
      {i === 0 && group.header !== undefined && (
        <div className={groupHeaderClassName}>{group.header}</div>
      )}
      <div className="flex items-center border-b hover:bg-muted/30 transition-colors">
        <div style={{ width: labelWidth }} className="shrink-0 px-3 py-2 min-w-0">
          {row.label}
        </div>
        <div
          className={cn('relative flex-1 h-9', onTrackClick && 'cursor-cell')}
          {...(onTrackClick ? { 'data-timeline-track': row.key, onClick: trackClick(row.key) } : {})}
        >
          {todayLeft !== null && (
            <div className="absolute top-0 h-full w-px bg-red-500/60 z-0" style={{ left: `${todayLeft}%` }} />
          )}
          {renderTrack(row)}
        </div>
      </div>
    </div>
  )));

  return (
    <>
      <TopScrollbar target={scroller} />
      <div ref={setScroller} className="overflow-x-auto rounded-lg border">
        <div style={{ minWidth: labelWidth + timelineWidth }}>
          {/* Шапка с делениями */}
          <div className="flex border-b bg-muted/40">
            <div style={{ width: labelWidth }} className="shrink-0 px-3 py-2 text-xs font-medium text-muted-foreground">
              {labelHeader}
            </div>
            <div className="relative flex-1 h-9">
              {ticks.map((tk, i) => (
                <div key={i} className="absolute top-0 h-full border-l border-border/60 pl-1 pt-2 text-[11px] text-muted-foreground"
                  style={{ left: `${tk.left}%` }}>
                  {tk.label}
                </div>
              ))}
            </div>
          </div>

          {background === undefined ? rows : (
            <div className="relative">
              {/* Слой стоит в DOM раньше строк и без z-index: дорожки лежат над ним. */}
              <div className="pointer-events-none absolute inset-y-0 right-0" style={{ left: labelWidth }}
                data-timeline-background="">
                {background}
              </div>
              {rows}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default TimelineGrid;
