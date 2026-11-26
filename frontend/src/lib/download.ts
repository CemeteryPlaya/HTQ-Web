/**
 * Отдать браузеру файл, полученный запросом (`responseType: 'blob'`).
 *
 * Выгрузки защищены JWT, поэтому обычная ссылка `<a href>` не годится: файл
 * качается запросом с заголовком авторизации, а браузеру отдаётся blob.
 */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Сколько живёт ссылка на открытый во вкладке blob: вкладка должна успеть
 *  его прочитать, а память — освободиться. */
const OPEN_REVOKE_MS = 60_000;

/**
 * Показать файл (PDF печатной формы) в новой вкладке. Браузер, заблокировавший
 * всплывающее окно — запрос шёл до открытия вкладки, жест пользователя уже
 * «остыл», — получает файл скачиванием, а не молчание.
 */
export function openBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const tab = window.open(url, '_blank');
  if (!tab) {
    URL.revokeObjectURL(url);
    saveBlob(blob, fileName);
    return;
  }
  tab.opener = null;
  window.setTimeout(() => URL.revokeObjectURL(url), OPEN_REVOKE_MS);
}
