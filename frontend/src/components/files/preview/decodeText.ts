/**
 * Текст файла для предпросмотра (спека волны 2, §2.4 п.3, AC-29).
 *
 * Сначала строгий UTF-8. Кусок файла (`truncated`: ответ 206 или обрезка на
 * клиенте) декодируется потоком без завершающего `decode()` — неполная
 * последовательность в конце куска остаётся в буфере декодера и отбрасывается,
 * а не становится ошибкой или `U+FFFD`. Строгий декодер отверг байты — значит,
 * это не UTF-8, и файл читается как `windows-1251`: так сохраняет CSV русский
 * Excel. Других кодировок нет — `windows-1251` декодирует любые байты.
 */

export type TextEncodingName = 'utf-8' | 'windows-1251';

export interface DecodedText {
  text: string;
  encoding: TextEncodingName;
}

function isDecodeError(error: unknown): boolean {
  return error instanceof TypeError || (error as Error | null)?.name === 'TypeError';
}

export function decodeText(bytes: Uint8Array, truncated: boolean): DecodedText {
  try {
    const strict = new TextDecoder('utf-8', { fatal: true });
    const text = truncated ? strict.decode(bytes, { stream: true }) : strict.decode(bytes);
    return { text, encoding: 'utf-8' };
  } catch (error) {
    if (!isDecodeError(error)) throw error;
  }
  return { text: new TextDecoder('windows-1251').decode(bytes), encoding: 'windows-1251' };
}
