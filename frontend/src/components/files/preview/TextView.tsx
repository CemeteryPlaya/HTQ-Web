/**
 * Текст: первый мебибайт, строгий UTF-8 или windows-1251 (спека волны 2,
 * §2.4 п.3, п.3а, AC-5, AC-6, AC-27, AC-29).
 *
 * Показ — `<pre>` с текстом как текстом, никакого `innerHTML`. Закрытие окна
 * отменяет запрос.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import { isKnownSize, PreviewHttpError, TEXT_HEAD_BYTES } from '@/components/files/previewKind';

import { decodeText, type DecodedText } from './decodeText';

const RANGE_HEADER = `bytes=0-${TEXT_HEAD_BYTES - 1}`;

/** Индикатор загрузки рендеров предпросмотра. */
export function PreviewLoading() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-1 items-center justify-center gap-2 p-10 text-sm text-muted-foreground" role="status">
      <Loader2 className="h-5 w-5 animate-spin" />
      {t('files.preview.loading', 'Загрузка…')}
    </div>
  );
}

interface TextResult extends DecodedText {
  truncated: boolean;
  empty: boolean;
}

function totalFromContentRange(header: string | null): number | null {
  const match = header?.match(/\/(\d+)\s*$/);
  return match ? Number(match[1]) : null;
}

/** Байты текста по правилам §2.4 п.3а. */
async function loadText(url: string, size: number | null | undefined, signal: AbortSignal): Promise<TextResult> {
  const known = isKnownSize(size);
  const useRange = !known || size > TEXT_HEAD_BYTES;
  let res = await fetch(url, useRange ? { signal, headers: { Range: RANGE_HEADER } } : { signal });
  // 416 на диапазон: файл не длиннее 1 048 575 байт — повтор целиком.
  let whole = false;
  if (res.status === 416 && useRange) {
    res = await fetch(url, { signal });
    whole = true;
  }
  if (!res.ok && res.status !== 206) throw new PreviewHttpError(res.status);

  let bytes = new Uint8Array(await res.arrayBuffer());
  let truncated = false;
  if (res.status === 206 && !whole) {
    const total = totalFromContentRange(res.headers?.get?.('Content-Range') ?? null);
    truncated = total !== null ? total > TEXT_HEAD_BYTES : known && size > TEXT_HEAD_BYTES;
  } else if (bytes.byteLength > TEXT_HEAD_BYTES) {
    bytes = bytes.slice(0, TEXT_HEAD_BYTES);
    truncated = true;
  }
  return { ...decodeText(bytes, truncated), truncated, empty: bytes.byteLength === 0 };
}

interface TextViewProps {
  url: string;
  size?: number | null;
  onFailed: () => void;
}

export function TextView({ url, size, onFailed }: TextViewProps) {
  const { t } = useTranslation();
  const [result, setResult] = useState<TextResult | null>(null);
  const failed = useRef(onFailed);
  useEffect(() => {
    failed.current = onFailed;
  });

  useEffect(() => {
    const controller = new AbortController();
    loadText(url, size, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setResult(next);
      },
      () => {
        if (!controller.signal.aborted) failed.current();
      },
    );
    return () => controller.abort();
  }, [url, size]);

  if (!result) return <PreviewLoading />;
  if (result.empty) {
    return (
      <p className="flex flex-1 items-center justify-center p-10 text-sm text-muted-foreground">
        {t('files.preview.empty', 'Файл пуст')}
      </p>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed sm:text-sm">
        {result.text}
      </pre>
      {(result.truncated || result.encoding === 'windows-1251') && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
          {result.truncated && <span>{t('files.preview.truncated', 'Показан первый 1 МБ')}</span>}
          {result.encoding === 'windows-1251' && (
            <span>{t('files.preview.encoding1251', 'Кодировка: Windows-1251')}</span>
          )}
        </div>
      )}
    </div>
  );
}

export default TextView;
