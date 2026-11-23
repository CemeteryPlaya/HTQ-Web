/* ------------------------------------------------------------------ */
/*  Global search — frontend fan-out aggregator                         */
/*                                                                      */
/*  The platform has no shared backend library and each microservice    */
/*  owns its own schema, so global search is assembled here: we query   */
/*  every domain's list endpoint in parallel (each exposes a free-text  */
/*  `search`/`q` param) and merge the normalized results.              */
/*                                                                      */
/*  Каждый источник изолирован (`runSource`): ни отказ сервера, ни      */
/*  СИНХРОННОЕ исключение при сборке запроса не гасят остальные. Именно  */
/*  синхронное исключение и погасило поиск целиком (H-07): вызов         */
/*  несуществующего `cmsApi.getNews` бросал TypeError ещё при сборке     */
/*  аргументов `Promise.all`, до всякого `.catch`, — и палитра писала    */
/*  «Ничего не найдено» всем и по любой строке.                          */
/* ------------------------------------------------------------------ */
import { fetchTasks } from '@/api/tasks';
import { fetchEmployees } from '@/api/hr';
import { searchFiles } from '@/api/fileManager';
import { cmsApi } from '@/api/cms';
import { fallback, FallbackNotAllowedError } from '@/lib/fallback';
import i18next from '@/i18n';

export type SearchCategory = 'task' | 'employee' | 'news' | 'file';

export interface GlobalSearchItem {
  /** Stable unique key for React lists / cmdk values. */
  id: string;
  category: SearchCategory;
  title: string;
  subtitle?: string;
  /** In-app route to navigate to on select. */
  href: string;
}

export interface GlobalSearchResult {
  items: GlobalSearchItem[];
  /**
   * Категории, чей источник не ответил (сбой, а не «нет доступа»). Палитра
   * пишет «часть результатов недоступна» — иначе пустая категория выглядела
   * бы как «ничего не нашлось», и человек искал бы не там.
   *
   * «Нет доступа» (401/403) сюда НЕ попадает: у половины сотрудников нет
   * кадрового модуля, и пометка висела бы у них на каждом поиске.
   */
  failed: SearchCategory[];
}

/** Max results surfaced per category in the palette. */
const PER_CATEGORY = 5;

interface SourceOutcome<T> {
  rows: T[];
  failed: boolean;
}

/**
 * Выполнить один источник так, чтобы он не мог уронить остальные.
 *
 * `load` — функция, а не готовый промис: синхронное исключение внутри неё
 * (опечатка в имени метода, сломанный импорт) тоже ловится здесь же.
 */
async function runSource<T>(
  label: string,
  load: () => Promise<T[]>,
): Promise<SourceOutcome<T>> {
  try {
    return { rows: await load(), failed: false };
  } catch (err) {
    // «Нет доступа» и «домен лежит» различаем по коду ответа: первое штатно
    // (у половины сотрудников нет доступа к HR), второе — авария.
    const status = (err as { response?: { status?: number } })?.response?.status;
    const denied = status === 401 || status === 403;
    try {
      // `site` шаблонный, но набор значений замкнут четырьмя литералами ниже —
      // это не данные, и кардинальность не разъедется.
      fallback(`search.global.${label}_unavailable`, null, {
        reason: denied
          ? i18next.t('search.degraded.forbidden')
          : i18next.t('search.degraded.unavailable'),
        expected: denied,
        cause: err,
        context: { status },
      });
    } catch (strictErr) {
      // Строгий режим (среда разработчика) запрещает молчаливую подмену. Но
      // подмены здесь и нет: сбой источника палитра показывает пометкой
      // «часть результатов недоступна». Бросить дальше значило бы снова
      // погасить ВСЮ выдачу из-за одного источника — ровно H-07. Поэтому в
      // строгом режиме причина уходит в консоль ошибкой, а не исключением.
      if (!(strictErr instanceof FallbackNotAllowedError)) throw strictErr;
      console.error(strictErr.message, err);
    }
    return { rows: [], failed: !denied };
  }
}

export async function globalSearchWithStatus(query: string): Promise<GlobalSearchResult> {
  const q = query.trim();
  if (q.length < 2) return { items: [], failed: [] };

  const [tasks, employees, files, news] = await Promise.all([
    runSource('tasks', () => fetchTasks({ search: q })),
    runSource('employees', () => fetchEmployees({ search: q, limit: String(PER_CATEGORY) })),
    runSource('files', () => searchFiles(q, PER_CATEGORY)),
    runSource('news', async () => {
      const res = await cmsApi.listNews({ q, page_size: PER_CATEGORY });
      return res.data?.items ?? [];
    }),
  ]);

  const items: GlobalSearchItem[] = [];

  for (const t of tasks.rows.slice(0, PER_CATEGORY)) {
    items.push({
      id: `task-${t.id}`,
      category: 'task',
      title: t.summary,
      subtitle: t.key,
      href: `/tasks/${t.id}`,
    });
  }

  for (const e of employees.rows.slice(0, PER_CATEGORY)) {
    const name =
      e.full_name ||
      [e.first_name, e.last_name].filter(Boolean).join(' ') ||
      e.email;
    items.push({
      id: `employee-${e.id}`,
      category: 'employee',
      title: name,
      subtitle: e.position_title || e.department_name || e.email,
      href: `/hr/employees/${e.id}`,
    });
  }

  for (const n of news.rows.slice(0, PER_CATEGORY)) {
    items.push({
      id: `news-${n.id}`,
      category: 'news',
      title: n.title,
      subtitle: n.category?.name || undefined,
      href: `/news/${n.slug}`,
    });
  }

  for (const f of files.rows.slice(0, PER_CATEGORY)) {
    items.push({
      id: `file-${f.id}`,
      category: 'file',
      title: f.name,
      subtitle: f.description || undefined,
      href: '/files',
    });
  }

  const failed: SearchCategory[] = [];
  if (tasks.failed) failed.push('task');
  if (employees.failed) failed.push('employee');
  if (news.failed) failed.push('news');
  if (files.failed) failed.push('file');

  return { items, failed };
}

/** Только найденное — для мест, которым пометка о сбоях не нужна. */
export async function globalSearch(query: string): Promise<GlobalSearchItem[]> {
  return (await globalSearchWithStatus(query)).items;
}
