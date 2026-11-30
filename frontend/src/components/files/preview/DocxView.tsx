/**
 * DOCX: отрисовка в отсоединённый узел, чистка и теневой корень (спека волны 2,
 * §2.4 п.3, AC-8, AC-26, AC-30, AC-31).
 *
 * Единственное место, где грузится `docx-preview` (`import('docx-preview')`).
 * Порядок шагов закреплён спекой:
 * 1) `renderAsync` в отсоединённый `div` — во фрейме вне документа ничего не
 *    выполняется, а чистка удалит фреймы до вставки; `renderAltChunks: false` —
 *    HTML-вставки не становятся фреймами, `useBase64URL: false` — встроенные
 *    картинки и шрифты приходят адресами `blob:`;
 * 2) `settleImages` — библиотека ставит `src` картинкам отложенной задачей;
 * 3) `sanitizeRendered`; 4) `collectBlobUrls` и вставка в теневой корень —
 *    стили документа не касаются страницы; 5) `watchRendered` — второй рубеж.
 * Закрытие окна отключает наблюдатель, затем освобождает каждый `blob:` и
 * очищает теневой корень.
 */
import { useEffect, useRef, useState } from 'react';

import { fetchBytesWithinLimit, PREVIEW_LIMITS, PreviewTooLargeError } from '@/components/files/previewKind';

import { collectBlobUrls, sanitizeRendered, settleImages, watchRendered } from './sanitizeRendered';
import { PreviewLoading } from './TextView';

const SETTLE_TIMEOUT_MS = 3000;

/** Стили обёртки документа внутри теневого корня: страница — белый лист. */
const SHADOW_BASE_CSS = `
:host { display: block; }
.docx-preview-wrapper { background: #f1f3f5; padding: 16px; }
.docx-preview-wrapper > section.docx-preview { background: #fff; margin: 0 auto 16px; box-shadow: 0 1px 4px rgba(0,0,0,.12); }
`;

interface DocxViewProps {
  url: string;
  onFailed: () => void;
  onTooLarge: () => void;
}

export function DocxView({ url, onFailed, onTooLarge }: DocxViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const callbacks = useRef({ onFailed, onTooLarge });
  useEffect(() => {
    callbacks.current = { onFailed, onTooLarge };
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const blobUrls = new Set<string>();
    let disconnect: (() => void) | null = null;
    let shadow: ShadowRoot | null = null;
    let container: HTMLDivElement | null = null;

    // Отрисовка закончилась уже после закрытия: адреса созданы, но в список
    // не попали, а очистка уже прошла — освобождаются сразу.
    const releaseDetached = () => {
      if (container) for (const blobUrl of collectBlobUrls(container)) URL.revokeObjectURL(blobUrl);
    };

    (async () => {
      const buf = await fetchBytesWithinLimit(url, PREVIEW_LIMITS.docx!, controller);
      if (signal.aborted) return;
      const { renderAsync } = await import('docx-preview');
      if (signal.aborted) return;
      container = document.createElement('div');
      await renderAsync(buf, container, container, {
        className: 'docx-preview',
        inWrapper: true,
        renderAltChunks: false,
        useBase64URL: false,
      });
      if (signal.aborted) {
        releaseDetached();
        return;
      }
      await settleImages(container, { timeoutMs: SETTLE_TIMEOUT_MS, signal });
      if (signal.aborted) {
        releaseDetached();
        return;
      }
      sanitizeRendered(container);
      for (const blobUrl of collectBlobUrls(container)) blobUrls.add(blobUrl);

      const host = hostRef.current;
      if (!host) return;
      shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
      const base = document.createElement('style');
      base.textContent = SHADOW_BASE_CSS;
      shadow.replaceChildren(base, container);
      disconnect = watchRendered(shadow, (blobUrl) => blobUrls.add(blobUrl));
      setReady(true);
    })().catch((error: unknown) => {
      if (error instanceof PreviewTooLargeError) {
        callbacks.current.onTooLarge();
        return;
      }
      if (signal.aborted) {
        releaseDetached();
        return;
      }
      callbacks.current.onFailed();
    });

    return () => {
      controller.abort();
      disconnect?.();
      if (container) for (const blobUrl of collectBlobUrls(container)) blobUrls.add(blobUrl);
      for (const blobUrl of blobUrls) URL.revokeObjectURL(blobUrl);
      blobUrls.clear();
      shadow?.replaceChildren();
    };
  }, [url]);

  return (
    <div className="relative min-h-0 flex-1 overflow-auto">
      {!ready && <PreviewLoading />}
      <div ref={hostRef} data-testid="docx-host" className={ready ? 'block' : 'hidden'} />
    </div>
  );
}

export default DocxView;
