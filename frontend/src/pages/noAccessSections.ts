/**
 * Разделы и уровни для экрана «Нет доступа» (`NoAccess.tsx`). Отдельным
 * модулем — чтобы файл экрана экспортировал только компоненты (fast refresh).
 */

/** Посадочная страница «вы вошли» — та же, куда раньше уводил гейт. */
export const HOME_PATH = '/myprofile';

/**
 * Разделы по первому сегменту адреса. Неизвестный раздел — общий текст
 * «нет доступа к этой странице», а не выдуманное название.
 */
const SECTIONS: Array<[prefix: string, key: string, fallback: string]> = [
  ['/bpp', 'bpp', 'Бюджет, закупки и оплаты'],
  ['/tender', 'tender', 'Тендеры'],
  ['/hr', 'hr', 'Кадры'],
  ['/holding', 'holding', 'Сводка группы'],
  ['/requests', 'requests', 'Запросы'],
  ['/signoff', 'signoff', 'Согласования'],
  ['/contracts', 'contracts', 'Договоры'],
  ['/manage', 'boards', 'Доски задач'],
  ['/tasks', 'tasks', 'Задачи'],
  ['/admin', 'admin', 'Администрирование'],
  ['/access', 'access', 'Роли и права'],
  ['/companies', 'companies', 'Компании группы'],
  ['/email', 'mail', 'Почта'],
  ['/messenger', 'messenger', 'Мессенджер'],
  ['/conference', 'conference', 'Конференции'],
];

export const LEVEL_FALLBACK: Record<string, string> = {
  read: 'просмотр',
  write: 'работа с документами',
  admin: 'администрирование',
};

export function sectionFor(pathname: string): { key: string; fallback: string } | null {
  for (const [prefix, key, fallback] of SECTIONS) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return { key, fallback };
  }
  return null;
}
