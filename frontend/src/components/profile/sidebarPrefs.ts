/**
 * Скрытые пункты сайдбара профиля (волна 5, п.3, спека §2.3).
 *
 * Список хранится в `UserProfile.settings.sidebar_hidden` и пишется одной
 * записью `settings_patch` (`PATCH users/v1/profile/me`): сервер меняет только
 * присланный ключ, остальные настройки целы. Скрытие — удобство, а не права:
 * пункт пропадает из меню, но адрес по-прежнему открывается гейтом маршрута.
 *
 * Литерал ключа живёт только здесь (и в типе профиля) — сторож в
 * `__tests__/sidebarPrefs.test.ts`.
 */

export const SIDEBAR_HIDDEN_KEY = 'sidebar_hidden';

/** «Мой профиль» и «Настройки» не скрываются: без них не вернуться в меню. */
export const NON_HIDEABLE: readonly string[] = ['profile', 'settings'];

/** Тот же шаблон id, что проверяет сервер у `sidebar_hidden`. */
export const MENU_ITEM_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Скрытые id из настроек профиля; мусор, чужие типы и несъёмные пункты отбрасываются. */
export function readHidden(settings: unknown): Set<string> {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return new Set();
  const raw = (settings as Record<string, unknown>)[SIDEBAR_HIDDEN_KEY];
  if (!Array.isArray(raw)) return new Set();
  const out = new Set<string>();
  for (const id of raw) {
    if (typeof id === 'string' && MENU_ITEM_ID.test(id) && !NON_HIDEABLE.includes(id)) out.add(id);
  }
  return out;
}

/**
 * Новый список скрытых: сначала сохранённые id пунктов, которых сейчас в меню
 * нет (права или модуль могут вернуться — выбор не теряется), в прежнем
 * порядке; затем черновик по доступным пунктам в порядке меню. Без несъёмных
 * и повторов; пусто — `null` (ключ удаляется).
 */
export function nextHidden(
  base: Iterable<string>,
  availableIds: readonly string[],
  draftHidden: ReadonlySet<string>,
): string[] | null {
  const available = new Set(availableIds);
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (seen.has(id) || NON_HIDEABLE.includes(id)) return;
    seen.add(id);
    out.push(id);
  };
  for (const id of base) {
    if (!available.has(id)) push(id);
  }
  for (const id of availableIds) {
    if (draftHidden.has(id)) push(id);
  }
  return out.length ? out : null;
}

/** Тело `settings_patch`: ровно один ключ. */
export function buildSidebarPatch(
  base: Iterable<string>,
  availableIds: readonly string[],
  draftHidden: ReadonlySet<string>,
): Record<string, string[] | null> {
  return { [SIDEBAR_HIDDEN_KEY]: nextHidden(base, availableIds, draftHidden) };
}

/** Новый список совпадает с сохранённым как множество — запрос не нужен. */
export function isUnchanged(stored: ReadonlySet<string>, next: string[] | null): boolean {
  const target = new Set(next ?? []);
  if (target.size !== stored.size) return false;
  for (const id of target) {
    if (!stored.has(id)) return false;
  }
  return true;
}
