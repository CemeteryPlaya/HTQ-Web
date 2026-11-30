/**
 * Страницы без оболочки приложения (спека волны 2, §2.6 п.8).
 *
 * На странице ссылки на файл `/s/f/<token>` не монтируются нижнее меню,
 * уведомления, конференции и почтовый баннер: их запросы ходят через общий
 * клиент, и на старой сессии его перехватчик увёл бы получателя ссылки
 * «любому» на `/login`. Портал поставщика (`/supplier/`) сюда не входит — это
 * модуль тендера, его поведение волна не меняет.
 */
export const BARE_PREFIXES = ['/s/f/'] as const;

export function isBareAppPath(pathname: string): boolean {
  return BARE_PREFIXES.some((prefix) => pathname === prefix.slice(0, -1) || pathname.startsWith(prefix));
}
