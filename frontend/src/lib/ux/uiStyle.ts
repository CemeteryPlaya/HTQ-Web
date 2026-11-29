/**
 * Вид интерфейса по адресу страницы: новый спокойный стиль (`calm`) или прежний
 * (`classic`).
 *
 * Решение владельца 29.11.2026: по аудиту вида приняты новые подложка, карточки,
 * заголовки, кнопки, таблицы и окна, но модули «Закупки и оплаты», тендер,
 * согласования и архив договоров косметикой не трогаем. У них общий с
 * остальной платформой kit, поэтому новый вид в kit висит на варианте Tailwind
 * `calm:` (`html[data-ui="calm"] &`, tailwind.config.ts), а признак на `<html>`
 * ставит `UiStyleScope` по адресу. Окна рендерятся порталом в `<body>`, и
 * признак на `<html>` достаётся им тоже.
 */
export type UiStyle = 'calm' | 'classic';

/** Адреса модулей, у которых остаётся прежний вид. */
export const CLASSIC_PREFIXES = ['/bpp', '/tender', '/supplier', '/signoff', '/contracts'] as const;

export function uiStyleFor(pathname: string): UiStyle {
  return CLASSIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
    ? 'classic'
    : 'calm';
}

/**
 * Страницы сайта для гостей (главная, проекты, услуги, новости, контакты).
 * У них свой маркетинговый набор — крупные заголовки и подписи КАПСОМ, — и
 * правила рабочих экранов (подписи обычным регистром) их не касаются.
 */
const SITE_PREFIXES = ['/projects', '/services', '/news', '/contacts'] as const;

export function isSitePage(pathname: string): boolean {
  return pathname === '/' || SITE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function applyUiStyle(pathname: string): void {
  const root = document.documentElement;
  root.dataset.ui = uiStyleFor(pathname);
  root.dataset.area = isSitePage(pathname) ? 'site' : 'work';
}
