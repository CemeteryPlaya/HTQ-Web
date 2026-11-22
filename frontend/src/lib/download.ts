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
