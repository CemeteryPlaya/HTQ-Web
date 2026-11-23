/**
 * api/access.ts
 * Клиент домена доступа (`/api/access/v1`) по замороженному контракту §4
 * спецификации стадии 2.
 *
 * Пути без завершающего слэша — бэкенд регистрирует оба написания
 * (`APPEND_SLASH=False`); придерживаемся одного стиля, как в api/signoff.ts.
 *
 * Слой транспортный: разбора и ветвлений здесь нет намеренно. Ответ `/me`
 * уже приходит в той же форме, в какой его потребляет `usePermissions`
 * (§4.5), поэтому нормализация была бы лишним местом для расхождения.
 */

import api from './client';
import { apiPath } from './endpoints';
import { ACCESS_ME_FIXTURE, usesAccessFixture } from './access.fixture';
import type {
  AccessFunctionsResponse,
  AccessMe,
  PositionRole,
  PositionRoleInput,
  Role,
  RoleAssignment,
  RoleInput,
  RoleHolder,
  RolePermission,
  RolePermissionInput,
} from '@/types/access';

const path = (suffix: string) => apiPath('access', suffix);

export const accessApi = {
  // ─── §4.1 Каталог ролей (глобальный) ──────────────────────────────────
  /** Плоский список: у роли нет ни веса, ни родителя — иерархию несёт должность. */
  listRoles: () => api.get<Role[]>(path('roles')),
  createRole: (body: RoleInput) => api.post<Role>(path('roles'), body),
  /**
   * Правка кода и названия. Код тоже: без этого копия навсегда оставалась бы
   * `<исходный>-copy`, а вторая копия того же исходника не завелась бы — код
   * уникален на всей платформе. У системной роли код заблокирован (409).
   */
  renameRole: (id: number, body: Partial<RoleInput>) =>
    api.patch<Role>(path(`roles/${id}`), body),
  /** 409 `in_use`, если роль назначена хоть одной должности или пользователю. */
  deleteRole: (id: number) => api.delete<void>(path(`roles/${id}`)),
  /**
   * Новая роль с той же глубиной по всем узлам.
   *
   * Одним запросом, а не «создать и потом скопировать права»: между двумя
   * запросами роль существовала бы пустой, и обрыв оставил бы в каталоге роль
   * без единого права — от настоящей она неотличима, а даёт ноль.
   */
  copyRole: (id: number, body: RoleInput) => api.post<Role>(path(`roles/${id}/copy`), body),
  /**
   * Кто сейчас держит роль — для диалога удаления.
   *
   * Отказ с одним числом («назначена трём должностям») не говорит, к кому
   * идти: снять роль по такому ответу нельзя.
   */
  getRoleHolders: (id: number) => api.get<RoleHolder[]>(path(`roles/${id}/holders`)),

  // ─── Реестр функций ───────────────────────────────────────────────────
  /** Дерево «модуль → функция → поле» плюс словари признаков и пресетов. */
  getFunctions: () => api.get<AccessFunctionsResponse>(path('functions')),

  // ─── §4.2 Глубина роли ────────────────────────────────────────────────
  getRolePermissions: (id: number) =>
    api.get<RolePermission[]>(path(`roles/${id}/permissions`)),
  /**
   * Набор заменяется ЦЕЛИКОМ.
   *
   * Отсутствие узла в списке означает «наследовать от предка», а пустой набор
   * флагов — запрет. Это разные вещи: первым узел оставляют в покое, вторым
   * закрывают поле внутри разрешённого модуля.
   */
  putRolePermissions: (id: number, permissions: RolePermissionInput[]) =>
    api.put<RolePermission[]>(path(`roles/${id}/permissions`), permissions),

  // ─── §4.3 Роли должности — штатный путь ───────────────────────────────
  getPositionRoles: (positionId: number) =>
    api.get<PositionRole[]>(path(`positions/${positionId}/roles`)),
  // Набор уходит с областью каждой роли: без неё сервер оставил бы область
  // как есть, но диалог показывает и правит её (H-12 ревью связности 22.11).
  putPositionRoles: (positionId: number, roles: PositionRoleInput[]) =>
    api.put<PositionRole[]>(path(`positions/${positionId}/roles`), { roles }),

  // ─── §4.4 Личные назначения — исключительный путь ──────────────────────
  getAssignments: (userId: number) =>
    api.get<RoleAssignment[]>(path(`assignments/${userId}`)),
  putAssignments: (userId: number, assignments: RoleAssignment[]) =>
    api.put<RoleAssignment[]>(path(`assignments/${userId}`), assignments),

  // ─── §4.5 Права текущего пользователя ─────────────────────────────────
  /**
   * Режим фикстуры — явный и только по флагу `VITE_ACCESS_FIXTURE=1`.
   * Это не fallback: он не срабатывает от ошибки запроса, поэтому реальная
   * поломка бэкенда остаётся видимой поломкой.
   */
  getMe: async (): Promise<AccessMe> => {
    if (usesAccessFixture()) return ACCESS_ME_FIXTURE;
    const res = await api.get<AccessMe>(path('me'));
    return res.data;
  },
};

export default accessApi;
