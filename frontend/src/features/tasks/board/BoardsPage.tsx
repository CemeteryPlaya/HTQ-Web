/**
 * Страница доски: `/tasks/board` (личная), `/tasks/board/department/:id`,
 * `/tasks/board/project/:id` (мастер-план §7.3). Шапка, холст с колонками,
 * фильтр в адресе, быстрая правка, настройки колонок (этап S1); окно
 * карточки по `?card=<id>`, панель «Запросы» по `?panel=requests`,
 * выключатель уведомлений доски (этап S2).
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { TasksLayout } from '@/components/tasks/TasksLayout';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/usePermissions';
import { errorStatus, explainedDetail } from '@/lib/apiError';
import { openCreateTask } from '@/lib/tasks/createTaskDialog';
import type { TaskStatus } from '@/types/tasks';

import { BoardCanvas } from './BoardCanvas';
import { BoardHeader } from './BoardHeader';
import { automationUrl, boardKeyFromPath, rememberBoard } from './boardRoutes';
import { BoardSettingsDialog } from './BoardSettingsDialog';
import { canvasStyle } from './boardColors';
import { CardModal } from './card/CardModal';
import {
  invalidateCard, useBoardNotifications, useCardParam, usePanelParam, useQuickCardEdit,
  useRequestsInbox,
} from './card/hooks';
import { TasksRequestsPanel } from './card/TasksRequestsPanel';
import { CardQuickEdit } from './CardQuickEdit';
import { FilterDrawer } from './FilterDrawer';
import {
  useBoard, useLoadMoreColumn, useMoveCard, useQuickAdd, useRenameCard, useSaveColumns,
} from './hooks/useBoard';
import { useBoardFilters } from './hooks/useBoardFilters';
import type { BoardCard, BoardColor, BoardKey, CardMember } from './types';

/** Новая задача без прав администратора задач начинается с этих статусов. */
const INITIAL_STATUSES: TaskStatus[] = ['backlog', 'todo'];

function BoardSkeleton() {
  return (
    <div className="flex gap-3 px-4 pt-3" aria-busy="true">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="w-[272px] shrink-0 space-y-2 rounded-xl bg-board-column p-2">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ))}
    </div>
  );
}

function BoardMissing({ notFound, detail }: { notFound: boolean; detail: string | null }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto mt-16 max-w-md space-y-3 rounded-xl bg-card p-6 text-center shadow-sm">
      <p className="font-medium">
        {notFound
          ? t('tasks.board.notFound', 'Доски нет или она вам не видна')
          : t('tasks.board.loadFailed', 'Доску не удалось загрузить')}
      </p>
      {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
      <Button asChild variant="outline">
        <Link to="/tasks/board">{t('tasks.board.toPersonal', 'К моей доске')}</Link>
      </Button>
    </div>
  );
}

/** Раздел «Задачи»: доска — его главная страница (этап S6a), с меню разделов
 * модуля слева. */
function BoardSection({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return <TasksLayout title={t('tasks.nav.tasks', 'Задачи')} wide>{children}</TasksLayout>;
}

export default function BoardsPage() {
  const location = useLocation();
  const { id } = useParams<{ id?: string }>();
  const boardKey = useMemo(() => boardKeyFromPath(location.pathname, id), [location.pathname, id]);

  if (!boardKey) {
    return <BoardSection><BoardMissing notFound detail={null} /></BoardSection>;
  }
  // Ссылка уведомления «автоматизация сломана» (`?automation=1`) ведёт на
  // страницу автоматизации доски (этап S5b).
  if (boardKey.kind !== 'personal' && new URLSearchParams(location.search).has('automation')) {
    return <Navigate replace to={automationUrl(boardKey)} />;
  }
  // Своё состояние у каждой доски: свёрнутые колонки, быстрая правка.
  return <BoardScreen key={`${boardKey.kind}:${'id' in boardKey ? boardKey.id : ''}`}
    boardKey={boardKey} />;
}

function BoardScreen({ boardKey }: { boardKey: BoardKey }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const permissions = usePermissions();
  const elevated = permissions.atLeast('tasks', 'admin');
  const { filters, setFilters, reset, active } = useBoardFilters();
  const { data: board, isLoading, error } = useBoard(boardKey, filters);
  const move = useMoveCard(boardKey, filters);
  const quickAdd = useQuickAdd(boardKey);
  const saveColumns = useSaveColumns(boardKey);
  const loadMore = useLoadMoreColumn(boardKey, filters);
  const rename = useRenameCard(boardKey);
  const quickEdit = useQuickCardEdit();
  const notifications = useBoardNotifications(boardKey);
  const inbox = useRequestsInbox();
  const cardParam = useCardParam();
  const panel = usePanelParam();
  const [filterOpen, setFilterOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quick, setQuick] = useState<{ card: BoardCard; anchor: DOMRect } | null>(null);

  // Участники для фильтра — все, кто встречался на этой доске: при
  // включённом фильтре часть карточек скрыта, а выбор не должен исчезать.
  const seenMembers = useRef(new Map<number, CardMember>());
  const members = useMemo(() => {
    for (const column of board?.columns ?? []) {
      for (const card of column.cards) {
        for (const member of card.members) seenMembers.current.set(member.user_id, member);
      }
    }
    return [...seenMembers.current.values()]
      .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'ru'));
  }, [board]);

  const title = board?.board.title
    ?? (boardKey.kind === 'personal' ? t('tasks.board.personalTitle', 'Мои задачи') : '…');

  // Открытая доска — последняя: `/tasks` в следующий раз ведёт на неё (R-03).
  const loaded = Boolean(board);
  useEffect(() => {
    if (loaded) rememberBoard(boardKey);
  }, [loaded, boardKey]);

  const shown = useMemo(() => {
    if (!board || !filters.hideEmpty || active === 0) return board;
    return { ...board, columns: board.columns.filter((column) => column.count > 0) };
  }, [board, filters.hideEmpty, active]);

  const onMove = useCallback((card: BoardCard, status: TaskStatus,
    before: number | null, after: number | null) => {
    move.mutate({ taskId: card.id, body: { status, before_id: before, after_id: after } });
  }, [move]);

  const { open: openCard } = cardParam;
  const onOpenCard = useCallback((card: BoardCard) => openCard(card.id), [openCard]);

  /** Перенос из окна карточки: карточка на этой доске — переносом доски
   * (место в колонке), иначе — сменой статуса задачи. Затем карточка и лента
   * перечитываются: перенос запускает правила доски. */
  const onModalMove = (task: { id: number }, status: TaskStatus) => {
    const refreshCard = () => invalidateCard(queryClient, task.id);
    const onBoard = board?.columns.some((column) => column.cards.some((card) => card.id === task.id));
    if (onBoard) move.mutate({ taskId: task.id, body: { status } }, { onSettled: refreshCard });
    else quickEdit.status.mutate({ taskId: task.id, status }, { onSettled: refreshCard });
  };

  const onQuickEdit = useCallback((card: BoardCard, anchor: HTMLElement) => {
    const host = anchor.closest('[data-testid^="board-card-"]') ?? anchor;
    setQuick({ card, anchor: host.getBoundingClientRect() });
  }, []);

  const onAdd = (status: TaskStatus, summary: string) => quickAdd.mutateAsync({
    summary,
    status,
    ...(boardKey.kind === 'department' ? { department_id: boardKey.id } : {}),
    ...(boardKey.kind === 'project' ? { project_id: boardKey.id } : {}),
  });

  const onSetColumn = (status: TaskStatus, change: { color?: BoardColor | null; hidden?: boolean }) => {
    if (!board) return;
    const columns = board.board.settings.columns;
    saveColumns.mutate({ ...columns, [status]: { ...columns[status], ...change } });
  };

  const canCreateIn = (status: TaskStatus) =>
    Boolean(board?.can.create) && (elevated || INITIAL_STATUSES.includes(status));

  // «+ Общая задача» — общее окно шапки (то же, что Ctrl+K). Отдел доски
  // подставляется, только если в него можно ставить задачи (`can.create`):
  // чужой отдел сервер отклонил бы (`task_department_forbidden`). Права —
  // только ЭТОЙ доски: `keepPreviousData` при переходе с доски на доску
  // показывает прошлую, и её `can` к новому отделу не относится. Пока своей
  // доски нет, кнопка на доске отдела неактивна — иначе окно ушло бы «как
  // Ctrl+K», без отдела; не загрузилась вовсе (ошибка) — открывается без него.
  const departmentBoardReady = boardKey.kind === 'department'
    && board?.board.kind === 'department' && board.board.id === boardKey.id;
  const createTaskDisabled = boardKey.kind === 'department' && !departmentBoardReady && !error;
  const onCreateTask = () => {
    if (boardKey.kind === 'department' && departmentBoardReady && board?.can.create === true) {
      openCreateTask({ department: boardKey.id });
    } else if (boardKey.kind === 'project') openCreateTask({ project: boardKey.id });
    else openCreateTask();
  };

  const notFound = errorStatus(error) === 404;
  const hiddenColumns = board ? board.columns.filter((column) => column.hidden).length : 0;

  return (
    <BoardSection>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border"
        style={canvasStyle(board?.board.color ?? null)}>
        <BoardHeader
          boardKey={boardKey}
          title={title}
          activeFilters={active}
          hiddenColumns={hiddenColumns}
          canAdmin={Boolean(board?.can.admin)}
          showViews={elevated}
          onOpenFilter={() => setFilterOpen(true)}
          onResetFilter={reset}
          onOpenSettings={() => setSettingsOpen(true)}
          notificationsEnabled={board?.board.notifications_enabled}
          onToggleNotifications={(enabled) => notifications.mutate(enabled)}
          requestsCount={inbox.data?.to_decide_count ?? 0}
          onOpenRequests={() => panel.setOpen(true)}
          onCreateTask={onCreateTask}
          createTaskDisabled={createTaskDisabled}
        />
        {shown && active > 0 && shown.columns.every((column) => column.hidden || column.count === 0) && (
          <p className="px-4 pt-3 text-sm text-muted-foreground">
            {t('tasks.board.filter.nothing', 'Под фильтр не подходит ни одна карточка.')}
          </p>
        )}
        <div className="min-h-0 flex-1">
          {isLoading && <BoardSkeleton />}
          {!isLoading && error && !board && (
            <BoardMissing notFound={notFound} detail={notFound ? null : explainedDetail(error)} />
          )}
          {shown && (
            <BoardCanvas
              board={shown}
              storageKey={`${boardKey.kind}:${'id' in boardKey ? boardKey.id : 'me'}`}
              onMove={onMove}
              onOpenCard={onOpenCard}
              onQuickEdit={onQuickEdit}
              onAdd={onAdd}
              addPending={quickAdd.isPending}
              canCreateIn={canCreateIn}
              onSetColumn={onSetColumn}
              onLoadMore={(status, offset) => loadMore.mutate({ status, offset })}
            />
          )}
        </div>
      </div>

      <FilterDrawer
        open={filterOpen}
        onOpenChange={setFilterOpen}
        filters={filters}
        onChange={setFilters}
        onReset={reset}
        members={members}
        personal={boardKey.kind === 'personal'}
      />
      {board && (
        <BoardSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          boardKey={boardKey}
          columns={board.board.settings.columns}
          saving={saveColumns.isPending}
          onSave={(columns) => saveColumns.mutateAsync(columns)}
        />
      )}
      {quick && board && (
        <CardQuickEdit
          card={quick.card}
          anchor={quick.anchor}
          columns={board.columns}
          onClose={() => setQuick(null)}
          onOpen={onOpenCard}
          onMove={(card, status) => onMove(card, status, null, null)}
          onRename={(card, summary) => rename.mutate({ taskId: card.id, summary })}
          onLabels={(card, ids) => quickEdit.labels.mutate({ taskId: card.id, ids })}
          onDates={(card, dates) => quickEdit.dates.mutate({ taskId: card.id, ...dates })}
          onCrew={(card, crew) => quickEdit.crew.mutate({ taskId: card.id, assignees: crew })}
        />
      )}
      {cardParam.cardId !== null && (
        <CardModal
          taskId={cardParam.cardId}
          columns={board?.columns ?? []}
          onClose={cardParam.close}
          onMove={onModalMove}
        />
      )}
      <TasksRequestsPanel
        open={panel.open}
        onOpenChange={panel.setOpen}
        onOpenCard={openCard}
        departmentId={boardKey.kind === 'department' && board?.can.admin ? boardKey.id : null}
      />
    </BoardSection>
  );
}
