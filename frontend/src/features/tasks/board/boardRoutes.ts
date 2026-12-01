/**
 * Адреса досок (мастер-план §7.3): `/tasks/board` — личная,
 * `/tasks/board/department/:id`, `/tasks/board/project/:id`.
 */
import type { Task } from '@/types/tasks';

import type { BoardKey, BoardsList } from './types';

/** Адрес страницы доски. */
export function boardUrl(key: BoardKey): string {
  if (key.kind === 'personal') return '/tasks/board';
  return key.kind === 'department'
    ? `/tasks/board/department/${key.id}` : `/tasks/board/project/${key.id}`;
}

/** Окно карточки задачи поверх личной доски — так её открывают «Мои задачи»
 * профиля и календарь (окно грузит задачу по id, от доски не зависит). */
export function cardUrl(taskId: number): string {
  return `/tasks/board?card=${taskId}`;
}

/** Разделы страницы автоматизации доски (этап S5, решение U-01; «Мои
 * шаблоны» — волна 4, п.12). */
export type AutomationSection =
  | 'rules' | 'card-buttons' | 'board-buttons' | 'due' | 'schedule' | 'log' | 'suggestions' | 'templates';

/** Страница автоматизации доски отдела или проекта; у личной её нет. */
export function automationUrl(key: Exclude<BoardKey, { kind: 'personal' }>,
  section: AutomationSection = 'rules'): string {
  return `${boardUrl(key)}/automation/${section}`;
}

/** Доска из адреса; `null` — адрес не про доску (кривой id). */
export function boardKeyFromPath(pathname: string, id: string | undefined): BoardKey | null {
  const kind = pathname.startsWith('/tasks/board/department/') ? 'department'
    : pathname.startsWith('/tasks/board/project/') ? 'project' : 'personal';
  if (kind === 'personal') return { kind };
  const number = Number(id);
  return Number.isInteger(number) && number > 0 ? { kind, id: number } : null;
}

/** Последняя открытая доска человека (этап S6a, решение R-03): `/tasks` ведёт
 * на неё. Хранится в браузере; хранилище недоступно (приватный режим) —
 * личная доска. */
const LAST_BOARD_KEY = 'tasks.board.last';
const BOARD_URL = /^\/tasks\/board(\/(department|project)\/\d+)?$/;

export function rememberBoard(key: BoardKey): void {
  try { window.localStorage.setItem(LAST_BOARD_KEY, boardUrl(key)); } catch { /* приватный режим */ }
}

export function lastBoardUrl(): string {
  try {
    const url = window.localStorage.getItem(LAST_BOARD_KEY);
    if (url && BOARD_URL.test(url)) return url;
  } catch { /* приватный режим */ }
  return '/tasks/board';
}

/** Поля задачи, по которым выбирается доска. */
export type TaskRefs = Pick<Task, 'id' | 'reporter' | 'assignee' | 'supervisor' | 'assignees' | 'department'
  | 'project'> & Partial<Pick<Task, 'delegates' | 'watchers' | 'department_ids'>>;

/** Участник — как `participant_q` сервера: автор, исполнители, руководитель,
 * делегаты, наблюдатели. Такая задача стоит на личной доске человека. */
export function participates(task: TaskRefs, userId: number): boolean {
  return task.reporter === userId || task.assignee === userId || task.supervisor === userId
    || (task.assignees ?? []).some((ref) => ref.user_id === userId)
    || (task.delegates ?? []).some((ref) => ref.user_id === userId)
    || (task.watchers ?? []).some((ref) => ref.user_id === userId);
}

/** «Открыть на доске» со страницы задачи (этап S6, решение F-02): участнику —
 * личная доска, остальным — доска отдела задачи (основного или отдела-участника)
 * из списка доступных досок, иначе доска проекта, иначе личная. */
export function taskBoardUrl(task: TaskRefs, userId: number | null, boards: BoardsList | undefined): string {
  const card = `?card=${task.id}`;
  if (userId !== null && participates(task, userId)) return `/tasks/board${card}`;
  const departments = new Set((boards?.departments ?? []).map((item) => item.id));
  const department = [task.department, ...(task.department_ids ?? [])]
    .find((id): id is number => typeof id === 'number' && departments.has(id));
  if (department !== undefined) return `/tasks/board/department/${department}${card}`;
  if (task.project !== null && (boards?.projects ?? []).some((item) => item.id === task.project)) {
    return `/tasks/board/project/${task.project}${card}`;
  }
  return `/tasks/board${card}`;
}
