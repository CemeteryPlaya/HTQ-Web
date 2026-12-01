/**
 * График отпусков на диаграмме Ганта (волна 3, п.18; спека §2.4 п.3–7).
 *
 * Шкала — год графика (`buildTimeline` общего каркаса), строки — сотрудники,
 * группы — отделы по `department_id` (одноимённые отделы разных веток — две
 * группы). Отрезок строки графика — `[date_from, date_to + 1 день)`, конец
 * строки включён; отпуск через 31 декабря обрезается и помечается
 * «продолжается в <год+1>». Выходные и праздники — один фоновый слой на всю
 * сетку, элемент на серию дней одного типа. Пересечения — в пределах отдела.
 * Пока график правится, клик по пустому месту дорожки предлагает отпуск на
 * 14 календарных дней с этого дня (`onAddAt`); запрос уходит только по
 * кнопке «Добавить» карточки.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import { enUS, ru } from 'date-fns/locale';
import { useTranslation } from 'react-i18next';

import { fetchProductionCalendar } from '@/api/calendar';
import type { ScheduleLine } from '@/api/hrDocs';
import {
  TIMELINE_BAR_ATTR, TimelineGrid, buildTimeline, spanPercent, type TimelineGroup,
} from '@/components/gantt/TimelineGrid';
import { cn } from '@/lib/utils';
import type { Employee } from '@/types/hr';

const LABEL_W = 220;
const NO_DEPARTMENT = 'none';

export const WEEKEND_CLASS = 'bg-muted-foreground/10';
export const HOLIDAY_CLASS = 'bg-muted-foreground/25';

interface Props {
  year: number;
  lines: ScheduleLine[];
  /** Сырой список сотрудников карточки (для пустых строк, пока график правится). */
  staff: Employee[];
  editable: boolean;
  onAddAt: (employeeId: number, from: string, to: string) => void;
}

interface Row {
  employeeId: number;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  lines: ScheduleLine[];
}

const iso = (day: Date) => format(day, 'yyyy-MM-dd');
const dmy = (s: string) => format(parseISO(s), 'dd.MM.yyyy');
const dm = (s: string) => format(parseISO(s), 'dd.MM');

const overlaps = (a: ScheduleLine, b: ScheduleLine) => a.date_from <= b.date_to && b.date_from <= a.date_to;

export function VacationGantt({ year, lines, staff, editable, onAddAt }: Props) {
  const { t, i18n } = useTranslation();
  const dateLocale = i18n.language?.startsWith('en') ? enUS : ru;
  const model = useMemo(() => buildTimeline(`${year}-01-01`, `${year + 1}-01-01`), [year]);
  const calendar = useQuery({
    queryKey: ['production-calendar', year],
    queryFn: () => fetchProductionCalendar(`${year}-01-01`, `${year}-12-31`),
  });

  const rows = useMemo(() => {
    const byEmployee = new Map<number, Row>();
    for (const line of lines) {
      const row = byEmployee.get(line.employee_id);
      if (row) row.lines.push(line);
      else {
        byEmployee.set(line.employee_id, {
          employeeId: line.employee_id, name: line.employee_name,
          departmentId: line.department_id ?? null, departmentName: line.department_name,
          lines: [line],
        });
      }
    }
    if (editable) {
      for (const e of staff) {
        if (e.status !== 'active' || byEmployee.has(e.id)) continue;
        byEmployee.set(e.id, {
          employeeId: e.id, name: e.full_name,
          departmentId: e.department_id ?? e.department ?? null, departmentName: e.department_name,
          lines: [],
        });
      }
    }
    return [...byEmployee.values()];
  }, [lines, staff, editable]);

  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('hr.docs.noLines', 'Строк пока нет — добавьте отпуска сотрудников.')}
      </p>
    );
  }

  // Группы по отделу: по имени, при равных именах — по id; «Без отдела» последней.
  const byDepartment = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.departmentId === null ? NO_DEPARTMENT : String(row.departmentId);
    byDepartment.set(key, [...(byDepartment.get(key) ?? []), row]);
  }
  const noDepartment = t('hr.docs.vacationGantt.noDepartment', 'Без отдела');
  const departments = [...byDepartment.entries()].map(([key, members]) => ({
    key,
    id: members[0].departmentId,
    name: key === NO_DEPARTMENT
      ? noDepartment
      : members.find((m) => m.departmentName)?.departmentName ?? `#${key}`,
    members: [...members].sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.employeeId - b.employeeId),
  })).sort((a, b) => {
    if (a.id === null) return b.id === null ? 0 : 1;
    if (b.id === null) return -1;
    return a.name.localeCompare(b.name, 'ru') || a.id - b.id;
  });

  // Пересечения — внутри отдела (у отпусков одного сотрудника тоже).
  const crossings = new Map<number, ScheduleLine[]>();
  const nameOf = new Map(rows.map((r) => [r.employeeId, r.name]));
  for (const dep of departments) {
    const all = dep.members.flatMap((m) => m.lines);
    for (const a of all) {
      const hits = all.filter((b) => b.id !== a.id && overlaps(a, b));
      if (hits.length > 0) crossings.set(a.id, hits);
    }
  }

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const nextYearStart = parseISO(`${year + 1}-01-01`);

  const groups: TimelineGroup[] = departments.map((dep) => ({
    key: dep.key,
    header: dep.name,
    rows: dep.members.map((m) => ({
      key: String(m.employeeId),
      label: <div className="truncate text-sm">{m.name}</div>,
    })),
  }));
  const rowByKey = new Map(rows.map((r) => [String(r.employeeId), r]));

  const barLabel = (line: ScheduleLine, clipped: boolean) => {
    const parts = [t('hr.docs.vacationGantt.bar', '{{name}}: {{from}}–{{to}}, {{days}} дн.', {
      name: line.employee_name, from: dmy(line.date_from), to: dmy(line.date_to), days: line.days,
    })];
    if (clipped) parts.push(t('hr.docs.vacationGantt.continues', 'продолжается в {{year}}', { year: year + 1 }));
    let text = parts.join(', ');
    const hits = crossings.get(line.id);
    if (hits) {
      const list = hits.map((h) => `${nameOf.get(h.employee_id) ?? h.employee_name} (${dm(h.date_from)}–${dm(h.date_to)})`).join(', ');
      text += `; ${t('hr.docs.vacationGantt.overlaps', 'пересекается с: {{list}}', { list })}`;
    }
    return text;
  };

  // Подложка: серия — подряд идущие дни одного типа из {weekend, holiday}.
  const series: { type: 'weekend' | 'holiday'; from: string; days: number }[] = [];
  const days = [...(calendar.data ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of days) {
    if (day.day_type !== 'weekend' && day.day_type !== 'holiday') continue;
    const last = series[series.length - 1];
    if (last && last.type === day.day_type
      && differenceInCalendarDays(parseISO(day.date), parseISO(last.from)) === last.days) {
      last.days += 1;
    } else {
      series.push({ type: day.day_type, from: day.date, days: 1 });
    }
  }
  const background = series.length === 0 ? undefined : series.map((s) => {
    const offset = differenceInCalendarDays(parseISO(s.from), model.start);
    return (
      <div
        key={s.from}
        data-day-type={s.type}
        className={cn('pointer-events-none absolute inset-y-0', s.type === 'holiday' ? HOLIDAY_CLASS : WEEKEND_CLASS)}
        style={{ left: `${(offset / model.totalDays) * 100}%`, width: `${(s.days / model.totalDays) * 100}%` }}
      />
    );
  });

  const ticks = model.ticks
    .filter((tk) => tk.left < 100)
    .map((tk) => ({ left: tk.left, label: format(tk.date, 'LLL', { locale: dateLocale }) }));

  return (
    <div className="grid gap-2">
      <TimelineGrid
        model={model}
        labelWidth={LABEL_W}
        labelHeader={t('hr.docs.vacationGantt.employeeColumn', 'Сотрудник')}
        ticks={ticks}
        groups={groups}
        groupHeaderClassName="flex items-center gap-2 border-b bg-muted/60 px-3 py-1.5 text-xs font-semibold text-foreground"
        background={background}
        onTrackClick={editable ? (rowKey, day) => {
          const to = addDays(day, 13);
          onAddAt(Number(rowKey), iso(day), iso(to) > yearEnd ? yearEnd : iso(to));
        } : undefined}
        renderTrack={(row) => rowByKey.get(row.key)!.lines.map((line) => {
          if (line.date_from > yearEnd || line.date_to < yearStart) return null;
          let end = addDays(parseISO(line.date_to), 1);
          const clipped = end > nextYearStart;
          if (clipped) end = nextYearStart;
          const { left, width } = spanPercent(model, parseISO(line.date_from), end);
          const label = barLabel(line, clipped);
          const crossing = crossings.has(line.id);
          return (
            <div
              key={line.id}
              {...{ [TIMELINE_BAR_ATTR]: '' }}
              role="img"
              aria-label={label}
              title={label}
              data-overlap={crossing ? 'true' : undefined}
              data-continues={clipped ? 'true' : undefined}
              className={cn(
                'absolute top-1/2 -translate-y-1/2 h-5 rounded-md bg-sky-500/80 shadow-sm z-[1] cursor-default',
                crossing && 'ring-2 ring-amber-500',
                clipped && 'rounded-r-none',
              )}
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          );
        })}
      />
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className={cn('h-2.5 w-2.5 rounded-sm', WEEKEND_CLASS)} />
          {t('hr.docs.vacationGantt.legendWeekend', 'выходной')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className={cn('h-2.5 w-2.5 rounded-sm', HOLIDAY_CLASS)} />
          {t('hr.docs.vacationGantt.legendHoliday', 'праздник')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-sky-500/80 ring-2 ring-amber-500" />
          {t('hr.docs.vacationGantt.legendOverlap', 'пересечение в отделе')}
        </span>
        {editable && (
          <span>{t('hr.docs.vacationGantt.addHint', 'Щёлкните по пустому месту строки — отпуск на 14 дней с этого дня.')}</span>
        )}
      </div>
    </div>
  );
}

export default VacationGantt;
