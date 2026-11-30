/**
 * PDF из `blob:` (спека волны 2, §2.4 п.3, AC-2, AC-23, AC-24, AC-27).
 *
 * Байты качаются целиком и показываются из `blob:`: встроенный просмотрщик
 * догружал бы большой PDF Range-запросами по ходу прокрутки, а подпись ссылки
 * живёт 5 минут — дальняя страница через 5 минут не загрузилась бы. Тип blob —
 * `application/pdf`, а не присланный сервером. Закрытие отменяет запрос и
 * освобождает `blob:`.
 *
 * Браузер без встроенного просмотрщика (`navigator.pdfViewerEnabled === false`)
 * сюда не доходит — карточку «Открыть / Скачать» рисует `FilePreview`.
 */
import { useEffect, useRef, useState } from 'react';

import { fetchBytesWithinLimit, PREVIEW_LIMITS, PreviewTooLargeError } from '@/components/files/previewKind';

import { PreviewLoading } from './TextView';

interface PdfViewProps {
  url: string;
  name: string;
  onFailed: () => void;
  onTooLarge: () => void;
}

export function PdfView({ url, name, onFailed, onTooLarge }: PdfViewProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const callbacks = useRef({ onFailed, onTooLarge });
  useEffect(() => {
    callbacks.current = { onFailed, onTooLarge };
  });

  useEffect(() => {
    const controller = new AbortController();
    let created: string | null = null;
    fetchBytesWithinLimit(url, PREVIEW_LIMITS.pdf!, controller)
      .then((buf) => {
        if (controller.signal.aborted) return;
        created = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
        setBlobUrl(created);
      })
      .catch((error: unknown) => {
        if (error instanceof PreviewTooLargeError) {
          callbacks.current.onTooLarge();
          return;
        }
        if (controller.signal.aborted) return;
        callbacks.current.onFailed();
      });
    return () => {
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [url]);

  if (!blobUrl) return <PreviewLoading />;
  return <iframe src={blobUrl} title={name} className="h-full w-full flex-1 border-0 bg-white" />;
}

export default PdfView;
