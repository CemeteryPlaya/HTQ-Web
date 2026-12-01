/* ------------------------------------------------------------------ */
/*  Tasks module — Resource-planning Gantt                             */
/*  Строки = ресурсы (сотрудники / техника), отрезки = их задачи.      */
/*  Шкала фиксирована окном [from, to] (планирование, а не факт).      */
/* ------------------------------------------------------------------ */
import React, { useMemo } from 'react';
import { parseISO, isValid, format } from 'date-fns';
import { ru } from 'date-fns/locale';
import { useTranslation } from 'react-i18next';
import { User, Truck } from 'lucide-react';
import {
  TimelineGrid, buildTimeline, spanPercent, type TimelineGroup, type TimelineRow,
} from '@/components/gantt/TimelineGrid';
import { TASK_STATUS_ORDER, statusHex, statusLabel } from '@/lib/tasks/status';
import type { ResourceRow, ResourceKind } from '@/types/tasks';

const KIND_META: Record<ResourceKind, { labelKey: string; icon: typeof User }> = {
  employee: { labelKey: 'tasks.pages.resources.kindEmployee', icon: User },
  equipment: { labelKey: 'tasks.pages.resources.kindEquipment', icon: Truck },
};

const LABEL_W = 240;

interface Props {
  resources: ResourceRow[];
  /** Окно таймлайна (YYYY-MM-DD). Шкала строится по нему, не по задачам. */
  rangeFrom: string;
  rangeTo: string;
  onTaskClick?: (taskId: string) => void;
}

function parseDate(s?: string | null): Date | null {
  if (!s) return null;
  const d = parseISO(s);
  return isValid(d) ? d : null;
}

export const ResourceGantt: React.FC<Props> = ({ resources, rangeFrom, rangeTo, onTaskClick }) => {
  const { t } = useTranslation();
  // Модель шкалы и геометрия отрезков — общий каркас `TimelineGrid` (волна 3);
  // вид закреплён `ResourceGanttGeometry.test.tsx`. Хук верхней полосы живёт
  // в `TimelineGrid`, поэтому «пусто ↔ данные» число хуков здесь не меняет.
  const model = useMemo(() => buildTimeline(rangeFrom, rangeTo), [rangeFrom, rangeTo]);

  if (resources.length === 0) {
    return (
      <p className="text-muted-foreground text-sm text-center py-12">
        {t('tasks.pages.resources.empty',
          'Нет ресурсов с задачами в выбранном периоде. Измените период или фильтры.')}
      </p>
    );
  }

  const ticks = model.ticks.map((tk) => ({ left: tk.left, label: format(tk.date, 'LLL yyyy', { locale: ru }) }));
  const byId = new Map(resources.map((r) => [r.resource_id, r]));

  const rowOf = (r: ResourceRow): TimelineRow => ({
    key: r.resource_id,
    label: (
      <>
        <div className="truncate text-sm">{r.resource_name}</div>
        {typeof r.meta?.department === 'string' && (
          <div className="truncate text-[11px] text-muted-foreground">{r.meta.department as string}</div>
        )}
        {typeof r.meta?.inventory_no === 'string' && (
          <div className="truncate text-[11px] text-muted-foreground">№ {r.meta.inventory_no as string}</div>
        )}
      </>
    ),
  });

  // Группа — подряд идущие ресурсы одного вида, заголовок у первой строки.
  const groups: TimelineGroup[] = [];
  for (const r of resources) {
    const last = groups[groups.length - 1];
    if (last && last.key === r.resource_kind) {
      last.rows.push(rowOf(r));
      continue;
    }
    const Meta = KIND_META[r.resource_kind];
    const Icon = Meta.icon;
    groups.push({
      key: r.resource_kind,
      header: <><Icon className="h-3.5 w-3.5" /> {t(Meta.labelKey)}</>,
      rows: [rowOf(r)],
    });
  }

  return (
    <div className="w-full">
      {/* Легенда */}
      <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {TASK_STATUS_ORDER.map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: statusHex(s) }} />
            {statusLabel(s, t)}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5 opacity-80">
          <span className="h-2.5 w-2.5 rounded-sm bg-black/25" />
          {t('tasks.pages.resources.legendRemaining', 'остаток (по прогрессу)')}
        </span>
      </div>

      <TimelineGrid
        model={model}
        labelWidth={LABEL_W}
        labelHeader={t('tasks.pages.resources.resourceColumn', 'Ресурс')}
        ticks={ticks}
        groups={groups}
        renderTrack={(row) => byId.get(row.key)!.allocated_tasks.map((task) => {
          const s = parseDate(task.start_date);
          const e = parseDate(task.end_date) ?? s;
          if (!s || !e) return null;
          const { left, width } = spanPercent(model, s, e);
          const color = statusHex(task.status);
          const tooltip =
            `${task.key} · ${task.title}\n${statusLabel(task.status, t)}\n` +
            `${format(s, 'dd.MM.yyyy')} — ${format(e, 'dd.MM.yyyy')}`;
          return (
            <div
              key={task.task_id}
              onClick={() => onTaskClick?.(task.task_id)}
              title={tooltip}
              className="absolute top-1/2 -translate-y-1/2 h-5 rounded-md shadow-sm overflow-hidden cursor-pointer z-[1] flex items-center"
              style={{ left: `${left}%`, width: `${width}%`, background: color, minWidth: 8 }}
            >
              <span className="truncate px-1.5 text-[10px] font-medium text-white/95">{task.key}</span>
              {/* остаток работы по прогрессу */}
              <span className="absolute right-0 top-0 h-full bg-black/25"
                style={{ width: `${(1 - task.progress) * 100}%` }} />
            </div>
          );
        })}
      />
    </div>
  );
};

export default ResourceGantt;
