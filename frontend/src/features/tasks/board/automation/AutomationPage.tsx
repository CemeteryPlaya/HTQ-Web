/**
 * Страница автоматизации доски отдела или проекта (этап S5, решение U-01):
 * `/tasks/board/{department|project}/:id/automation/:section?`, как
 * отдельный экран Butler в Trello — слева разделы, справа список или
 * конструктор (`?edit=new|<id>` — перезагрузка его не теряет). Видят все,
 * кто видит доску; правит администратор доски (решение U-03).
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CalendarClock, LayoutDashboard, ListChecks, MousePointerClick, Zap } from 'lucide-react';

import { TasksLayout } from '@/components/tasks/TasksLayout';
import { Skeleton } from '@/components/ui/skeleton';
import { errorStatus } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { automationUrl, boardKeyFromPath, boardUrl, type AutomationSection } from '../boardRoutes';
import { useBoard } from '../hooks/useBoard';
import { EMPTY_FILTERS, type SharedBoardKey } from '../types';
import { AutomationBuilder } from './AutomationBuilder';
import { AutomationList } from './AutomationList';
import { useBoardAutomations } from './hooks';
import { AutomationRefsProvider } from './refs';
import type { AutomationKind } from './types';

const K = 'tasks.automation';

const SECTIONS: ReadonlyArray<{ section: AutomationSection; kind: AutomationKind; icon: typeof Zap }> = [
  { section: 'rules', kind: 'rule', icon: Zap },
  { section: 'card-buttons', kind: 'card_button', icon: MousePointerClick },
  { section: 'board-buttons', kind: 'board_button', icon: LayoutDashboard },
];

/** Разделы S5b — пока подписью «скоро», чтобы было видно, что их ждать. */
const LATER: ReadonlyArray<{ key: string; icon: typeof Zap }> = [
  { key: 'due', icon: CalendarClock },
  { key: 'schedule', icon: CalendarClock },
  { key: 'log', icon: ListChecks },
];

export default function AutomationPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const { id } = useParams<{ id?: string }>();
  const key = useMemo(() => boardKeyFromPath(location.pathname, id), [location.pathname, id]);
  if (!key || key.kind === 'personal') {
    return (
      <TasksLayout title={t('tasks.nav.tasks', 'Задачи')}>
        <p className="text-sm text-muted-foreground">{t(`${K}.noBoard`)}</p>
      </TasksLayout>
    );
  }
  return <AutomationScreen key={`${key.kind}:${key.id}`} boardKey={key} />;
}

function AutomationScreen({ boardKey }: { boardKey: SharedBoardKey }) {
  const { t } = useTranslation();
  const { section: raw } = useParams<{ section?: string }>();
  const [params, setParams] = useSearchParams();
  const current = SECTIONS.find((item) => item.section === raw) ?? SECTIONS[0];
  const { data: board, error: boardError } = useBoard(boardKey, EMPTY_FILTERS);
  const { data: automations = [], isLoading } = useBoardAutomations(boardKey);
  const canEdit = Boolean(board?.can.admin);
  const items = automations.filter((item) => item.kind === current.kind);
  const edit = params.get('edit');
  const editing = edit === 'new' ? null : automations.find((item) => String(item.id) === edit) ?? undefined;

  const openBuilder = (value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete('edit'); else next.set('edit', value);
    setParams(next, { replace: value === null });
  };

  if (boardError && errorStatus(boardError) === 404) {
    return (
      <TasksLayout title={t('tasks.nav.tasks', 'Задачи')}>
        <p className="text-sm text-muted-foreground">{t('tasks.board.notFound')}</p>
      </TasksLayout>
    );
  }

  return (
    <TasksLayout title={t('tasks.nav.tasks', 'Задачи')} wide>
      <AutomationRefsProvider boardKey={boardKey} automations={automations}>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex flex-wrap items-center gap-3 border-b pb-3">
            <Link to={boardUrl(boardKey)} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" />{t(`${K}.back`)}
            </Link>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Zap className="h-5 w-5 text-amber-500" />
              {t(`${K}.title`)}{board?.board.title ? ` · ${board.board.title}` : ''}
            </h2>
          </div>
          <div className="mt-4 grid min-h-0 gap-4 md:grid-cols-[200px_minmax(0,1fr)]">
            <nav aria-label={t(`${K}.sectionsLabel`)} className="flex gap-1 overflow-x-auto md:flex-col">
              {SECTIONS.map((item) => (
                <NavLink key={item.section} to={automationUrl(boardKey, item.section)}
                  className={({ isActive }) => cn(
                    'flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm',
                    isActive || item.section === current.section ? 'bg-primary/10 font-medium text-primary'
                      : 'text-muted-foreground hover:bg-muted',
                  )}>
                  <item.icon className="h-4 w-4" />
                  {t(`${K}.sections.${item.kind}`)}
                  <span className="ml-auto text-xs">{automations.filter((a) => a.kind === item.kind).length}</span>
                </NavLink>
              ))}
              {LATER.map((item) => (
                <span key={item.key} className="flex shrink-0 items-center gap-2 px-3 py-2 text-sm text-muted-foreground/60">
                  <item.icon className="h-4 w-4" />{t(`${K}.later.${item.key}`)}
                </span>
              ))}
            </nav>
            <div className="min-w-0 pb-6">
              {isLoading ? <Skeleton className="h-40 w-full" />
                : edit !== null && canEdit && editing !== undefined ? (
                  <AutomationBuilder key={edit} boardKey={boardKey} kind={editing?.kind ?? current.kind}
                    automation={editing}
                    onDone={() => openBuilder(null)} />
                ) : (
                  <>
                    <p className="mb-3 text-sm text-muted-foreground">{t(`${K}.about.${current.kind}`)}</p>
                    <AutomationList boardKey={boardKey} kind={current.kind} items={items} canEdit={canEdit}
                      onCreate={() => openBuilder('new')} onEdit={(itemId) => openBuilder(String(itemId))} />
                  </>
                )}
            </div>
          </div>
        </div>
      </AutomationRefsProvider>
    </TasksLayout>
  );
}
