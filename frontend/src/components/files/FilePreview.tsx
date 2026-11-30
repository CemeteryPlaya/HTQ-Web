/**
 * Общий предпросмотр файла (спека волны 2, §2.4).
 *
 * `FilePreview` — окно во весь экран, `FilePreviewBody` — то же содержимое без
 * окна (страница ссылки `/s/f/<token>`). Ссылку на байты компонент каждый раз
 * просит у вызывающего (`loadLink`): о правах и журналах он не знает, а между
 * открытиями ссылку не держит — у подписи 5 минут, и каждое открытие
 * журналируется у владельца. Закрытие окна размонтирует содержимое: запросы
 * отменяются, `blob:` освобождаются.
 *
 * Тяжёлые библиотеки (`docx-preview`, SheetJS) грузятся только динамическим
 * `import()` внутри своих рендеров, поэтому статический импорт этого модуля их
 * в чанк не тянет (§2.4 п.4).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, ExternalLink, FileQuestion, FileWarning, Loader2, RotateCcw } from 'lucide-react';

import { downloadFileUrl } from '@/api/fileManager';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { exceedsLimit, previewKind } from './previewKind';
import { DocxView } from './preview/DocxView';
import { ImageView } from './preview/ImageView';
import { MediaView } from './preview/MediaView';
import { PdfView } from './preview/PdfView';
import { SheetView } from './preview/SheetView';
import { PreviewLoading, TextView } from './preview/TextView';

export type PreviewLinkMode = 'inline' | 'attachment';
export type PreviewLoadLink = (mode: PreviewLinkMode) => Promise<{ url: string }>;

/**
 * Ошибка выдачи ссылки с готовым текстом для человека (§2.4 п.1). Её бросает
 * вызывающий, который знает, что сказать (страница ссылки: «Ссылка не
 * работает…», «Повторите через N с.»). Предпросмотр показывает `message` как
 * есть и `reportApiError` на ней не зовёт; «Повторить» — только при `retryable`.
 */
export class PreviewLinkError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'PreviewLinkError';
    this.retryable = retryable;
  }
}

/**
 * Классы `DialogContent` окна предпросмотра (§2.4 п.1). Kit не правится:
 * базовый набор перекрывает базовые классы окна (`twMerge` сводит конфликты
 * тех же вариантов), второй — нижний лист спокойного вида теми же вариантами
 * `calm:max-sm:`, иначе на телефоне осталось бы окно на 92 % высоты.
 * `max-h-[none]` стоит рядом с `max-h-none`: tailwind-merge 2.6 не знает
 * `max-h-none` и не снял бы им `max-h-[90vh]` kit, а произвольное значение
 * той же группы снимает.
 */
export const previewContentClass = [
  'left-0 top-0 translate-x-0 translate-y-0 h-[100dvh] w-full max-w-none max-h-none max-h-[none] rounded-none',
  'sm:left-[50%] sm:top-[50%] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:h-[94dvh] sm:w-[96vw] sm:max-w-[96vw] sm:rounded-lg',
  'flex flex-col gap-0 p-0 sm:p-0 overflow-hidden',
  'calm:max-sm:top-0 calm:max-sm:h-[100dvh] calm:max-sm:max-h-none calm:max-sm:max-h-[none] calm:max-sm:rounded-t-none calm:max-sm:pt-0 calm:max-sm:pb-[env(safe-area-inset-bottom)] calm:max-sm:before:hidden',
].join(' ');

interface PreviewProps {
  name: string;
  mime: string;
  size?: number | null;
  loadLink: PreviewLoadLink;
}

export interface FilePreviewProps extends PreviewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export interface FilePreviewBodyProps extends PreviewProps {
  /** Ссылка, уже выданная вызывающим: при монтировании `loadLink` не зовётся. */
  initialUrl?: string;
}

type LinkState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'ready'; url: string }
  | { phase: 'error'; message: string; retryable: boolean };

/** Что показал рендер вместо содержимого. */
type ViewIssue = null | 'failed' | 'tooLarge' | 'playFailed';

const UNITS = ['files.unitB', 'files.unitKB', 'files.unitMB', 'files.unitGB'] as const;
const UNIT_FALLBACK = ['Б', 'КБ', 'МБ', 'ГБ'];

function useFormatBytes() {
  const { t } = useTranslation();
  return useCallback(
    (bytes: number) => {
      if (bytes <= 0) return `0 ${t(UNITS[0], UNIT_FALLBACK[0])}`;
      const i = Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
      return `${parseFloat((bytes / 1024 ** i).toFixed(1))} ${t(UNITS[i], UNIT_FALLBACK[i])}`;
    },
    [t],
  );
}

function pdfViewerMissing(): boolean {
  return typeof navigator !== 'undefined'
    && (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled === false;
}

function PreviewCard({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div data-preview-card className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="rounded-full bg-muted p-3 text-muted-foreground">{icon}</div>
        <p className="text-sm font-medium text-foreground">{title}</p>
        {children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}
      </div>
    </div>
  );
}

function PreviewPane({ name, mime, size, loadLink, initialUrl, inDialog }: FilePreviewBodyProps & { inDialog: boolean }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const formatBytes = useFormatBytes();

  const kind = useMemo(() => previewKind(mime, name), [mime, name]);
  const tooLargeBySize = exceedsLimit(kind, size);
  const emptyText = kind === 'text' && size === 0;
  const needsLink = kind !== 'none' && !tooLargeBySize && !emptyText;

  // Вызывающие передают `loadLink` стрелкой: новая функция на каждый рендер
  // не должна перезапрашивать ссылку.
  const loadLinkRef = useRef(loadLink);
  useEffect(() => {
    loadLinkRef.current = loadLink;
  });

  const [attempt, setAttempt] = useState(0);
  const [link, setLink] = useState<LinkState>(() => {
    if (!needsLink) return { phase: 'idle' };
    return initialUrl ? { phase: 'ready', url: initialUrl } : { phase: 'loading' };
  });
  const [issue, setIssue] = useState<ViewIssue>(null);
  const [downloading, setDownloading] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const linkErrorState = useCallback(
    (error: unknown): LinkState => {
      if (error instanceof PreviewLinkError) {
        return { phase: 'error', message: error.message, retryable: error.retryable };
      }
      const message = t('files.preview.openFailed', 'Не удалось открыть файл');
      reportApiError(error, message);
      return { phase: 'error', message, retryable: true };
    },
    [t],
  );

  useEffect(() => {
    if (!needsLink) return undefined;
    if (attempt === 0 && initialUrl) return undefined;
    let current = true;
    loadLinkRef.current('inline').then(
      ({ url }) => {
        if (current) setLink({ phase: 'ready', url });
      },
      (error: unknown) => {
        if (current) setLink(linkErrorState(error));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt, needsLink, initialUrl, linkErrorState]);

  const retry = useCallback(() => {
    setIssue(null);
    setLink({ phase: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  const refreshLink = useCallback(async () => (await loadLinkRef.current('inline')).url, []);
  const onLinkError = useCallback((error: unknown) => setLink(linkErrorState(error)), [linkErrorState]);
  const onFailed = useCallback(() => setIssue('failed'), []);
  const onTooLarge = useCallback(() => setIssue('tooLarge'), []);
  const onPlaybackFailed = useCallback(() => setIssue('playFailed'), []);

  const download = useCallback(async () => {
    setDownloading(true);
    try {
      const { url } = await loadLinkRef.current('attachment');
      downloadFileUrl(url);
    } catch (error) {
      if (error instanceof PreviewLinkError) {
        toast({ title: error.message, variant: 'destructive' });
      } else {
        reportApiError(error, t('files.preview.downloadFailed', 'Не удалось скачать файл'));
      }
    } finally {
      if (alive.current) setDownloading(false);
    }
  }, [t, toast]);

  const downloadButton = (
    <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => void download()} disabled={downloading}>
      <Download className="h-4 w-4" />
      {t('files.preview.download', 'Скачать')}
    </Button>
  );
  const retryButton = (
    <Button type="button" size="sm" className="gap-2" onClick={retry}>
      <RotateCcw className="h-4 w-4" />
      {t('files.preview.retry', 'Повторить')}
    </Button>
  );

  let content: ReactNode;
  if (kind === 'none') {
    content = (
      <PreviewCard icon={<FileQuestion className="h-6 w-6" />} title={t('files.preview.unsupported', 'Предпросмотр недоступен для этого типа файла')}>
        {downloadButton}
      </PreviewCard>
    );
  } else if (tooLargeBySize || issue === 'tooLarge') {
    content = (
      <PreviewCard icon={<FileWarning className="h-6 w-6" />} title={t('files.preview.tooLarge', 'Файл слишком большой для предпросмотра')}>
        {downloadButton}
      </PreviewCard>
    );
  } else if (emptyText) {
    content = (
      <p className="flex flex-1 items-center justify-center p-10 text-sm text-muted-foreground">
        {t('files.preview.empty', 'Файл пуст')}
      </p>
    );
  } else if (link.phase === 'error') {
    content = (
      <PreviewCard icon={<AlertTriangle className="h-6 w-6" />} title={link.message}>
        {link.retryable && retryButton}
      </PreviewCard>
    );
  } else if (issue === 'failed') {
    content = (
      <PreviewCard icon={<AlertTriangle className="h-6 w-6" />} title={t('files.preview.openFailed', 'Не удалось открыть файл')}>
        {retryButton}
      </PreviewCard>
    );
  } else if (issue === 'playFailed') {
    content = (
      <PreviewCard icon={<AlertTriangle className="h-6 w-6" />} title={t('files.preview.playFailed', 'Не удалось воспроизвести')}>
        {downloadButton}
      </PreviewCard>
    );
  } else if (link.phase !== 'ready') {
    content = <PreviewLoading />;
  } else if (kind === 'pdf' && pdfViewerMissing()) {
    content = (
      <PreviewCard icon={<FileWarning className="h-6 w-6" />} title={t('files.preview.noPdfViewer', 'Браузер не показывает PDF внутри страницы')}>
        <Button asChild size="sm" className="gap-2">
          <a href={link.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-4 w-4" />
            {t('files.preview.open', 'Открыть')}
          </a>
        </Button>
        {downloadButton}
      </PreviewCard>
    );
  } else {
    const key = `${attempt}`;
    switch (kind) {
      case 'pdf':
        content = <PdfView key={key} url={link.url} name={name} onFailed={onFailed} onTooLarge={onTooLarge} />;
        break;
      case 'image':
        content = <ImageView key={key} url={link.url} name={name} />;
        break;
      case 'video':
      case 'audio':
        content = (
          <MediaView
            key={key}
            kind={kind}
            url={link.url}
            name={name}
            refreshLink={refreshLink}
            onLinkError={onLinkError}
            onPlaybackFailed={onPlaybackFailed}
          />
        );
        break;
      case 'text':
        content = <TextView key={key} url={link.url} size={size} onFailed={onFailed} />;
        break;
      case 'docx':
        content = <DocxView key={key} url={link.url} onFailed={onFailed} onTooLarge={onTooLarge} />;
        break;
      case 'sheet':
        content = <SheetView key={key} url={link.url} onFailed={onFailed} onTooLarge={onTooLarge} />;
        break;
      default:
        content = null;
    }
  }

  const sizeText = typeof size === 'number' && Number.isFinite(size) && size >= 0 ? formatBytes(size) : null;
  const titleClass = 'truncate text-sm font-semibold leading-tight text-foreground sm:text-base';

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col bg-background', !inDialog && 'rounded-xl border')}>
      <div className={cn('flex min-h-[44px] items-center gap-3 border-b px-4 py-3', inDialog && 'pr-14 sm:pr-16')}>
        <div className="min-w-0 flex-1">
          {inDialog ? (
            <DialogTitle className={titleClass}>{name}</DialogTitle>
          ) : (
            <h2 className={titleClass}>{name}</h2>
          )}
          {sizeText && <p className="mt-0.5 text-xs text-muted-foreground">{sizeText}</p>}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 gap-2"
          aria-label={t('files.preview.downloadFile', 'Скачать файл')}
          onClick={() => void download()}
          disabled={downloading}
        >
          {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          <span className="hidden sm:inline">{t('files.preview.download', 'Скачать')}</span>
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{content}</div>
    </div>
  );
}

/** Предпросмотр в окне во весь экран. Кнопка закрытия — одна, из kit. */
export function FilePreview({ open, onOpenChange, name, mime, size, loadLink }: FilePreviewProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={previewContentClass} aria-describedby={undefined}>
        {open && <PreviewPane name={name} mime={mime} size={size} loadLink={loadLink} inDialog />}
      </DialogContent>
    </Dialog>
  );
}

/** Предпросмотр без окна — для страницы ссылки. */
export function FilePreviewBody({ name, mime, size, loadLink, initialUrl }: FilePreviewBodyProps) {
  return <PreviewPane name={name} mime={mime} size={size} loadLink={loadLink} initialUrl={initialUrl} inDialog={false} />;
}

export default FilePreview;
