/**
 * Вкладка «Мне поделились» (спека волны 2, §2.6 п.5): файлы, к которым
 * коллеги открыли доступ лично мне. Ссылка на байты — та же
 * `department-files/<id>/link`: сервер пускает держателя доступа. Кнопки
 * «Поделиться» здесь нет — получатель выдавать дальше не может.
 *
 * `?file=<id>` (ссылка из уведомления) один раз открывает предпросмотр после
 * загрузки списка; файла в списке нет — тост и снятие параметра.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Download, Eye, Info, Inbox, Loader2, FileText } from 'lucide-react';

import { downloadFileUrl, fetchDepartmentFileLink, fetchSharedWithMe } from '@/api/fileManager';
import { FilePreview, PreviewLinkError } from '@/components/files/FilePreview';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { errorStatus, explainedDetail } from '@/lib/apiError';
import type { SharedWithMeItem } from '@/types/fileManager';

import FilePropertiesDialog from './FilePropertiesDialog';

const SHARED_WITH_ME_KEY = ['department-files', 'shared-with-me'] as const;

const UNITS = ['files.unitB', 'files.unitKB', 'files.unitMB', 'files.unitGB'] as const;

function formatDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function SharedWithMe() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [preview, setPreview] = useState<SharedWithMeItem | null>(null);
  const [propertiesId, setPropertiesId] = useState<number | null>(null);
  const handledFile = useRef<string | null>(null);

  const { data: items = [], isLoading, isSuccess } = useQuery({
    queryKey: SHARED_WITH_ME_KEY,
    queryFn: fetchSharedWithMe,
  });

  const formatBytes = (bytes: number) => {
    if (!bytes || bytes <= 0) return `0 ${t(UNITS[0])}`;
    const i = Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${parseFloat((bytes / 1024 ** i).toFixed(1))} ${t(UNITS[i])}`;
  };

  const goneText = t('files.sharedWithMe.gone', 'Доступ к файлу закончился или отозван');

  const accessGone = useCallback(() => {
    toast({ title: goneText, variant: 'destructive' });
    void queryClient.invalidateQueries({ queryKey: SHARED_WITH_ME_KEY });
  }, [goneText, queryClient, toast]);

  /** Ссылка из этой вкладки: 403/404 значит, доступ закончился. */
  const linkFor = useCallback(
    async (fileId: number, mode: 'inline' | 'attachment') => {
      try {
        return await fetchDepartmentFileLink(fileId, mode);
      } catch (err) {
        const status = errorStatus(err);
        if (status === 403 || status === 404) {
          accessGone();
          throw new PreviewLinkError(goneText, false);
        }
        throw err;
      }
    },
    [accessGone, goneText],
  );

  const download = async (item: SharedWithMeItem) => {
    try {
      const { url } = await linkFor(item.file.id, 'attachment');
      downloadFileUrl(url);
    } catch (err) {
      if (err instanceof PreviewLinkError) return;
      toast({
        title: t('files.actions.downloadErrorTitle', 'Не удалось скачать файл'),
        description: explainedDetail(err) || t('files.actions.downloadError', 'Попробуйте ещё раз'),
        variant: 'destructive',
      });
    }
  };

  // Переход из уведомления: `?file=<id>` — один раз после загрузки списка.
  const fileParam = searchParams.get('file');
  useEffect(() => {
    if (!isSuccess || !fileParam || handledFile.current === fileParam) return;
    handledFile.current = fileParam;
    const target = items.find((item) => String(item.file.id) === fileParam);
    if (target) {
      setPreview(target);
      return;
    }
    toast({ title: goneText, variant: 'destructive' });
    const next = new URLSearchParams(searchParams);
    next.delete('file');
    setSearchParams(next, { replace: true });
  }, [fileParam, goneText, isSuccess, items, searchParams, setSearchParams, toast]);

  const closePreview = () => {
    setPreview(null);
    if (searchParams.has('file')) {
      const next = new URLSearchParams(searchParams);
      next.delete('file');
      setSearchParams(next, { replace: true });
    }
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-20" role="status">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <>
      {items.length === 0 ? (
        <Card className="border-dashed bg-background/40">
          <CardContent className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="rounded-full bg-muted/40 p-4">
              <Inbox className="h-10 w-10 text-muted-foreground/60" />
            </div>
            <p className="font-medium text-muted-foreground">
              {t('files.sharedWithMe.empty', 'С вами пока ничем не поделились')}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <Card key={item.share_id} className="group border-border/40">
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <FileText className="mt-0.5 h-8 w-8 shrink-0 text-primary/70" />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => setPreview(item)}
                      className="block w-full truncate rounded-sm text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title={item.file.name}
                    >
                      {item.file.name}
                    </button>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      <span>{formatBytes(item.file.file_size)}</span>
                      <span>{t('files.sharedWithMe.from', { name: item.shared_by_name, defaultValue: 'от {{name}}' })}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground/80">
                      <span>{item.department_name}</span>
                      <span>{t('files.sharedWithMe.until', { date: formatDay(item.expires_at), defaultValue: 'до {{date}}' })}</span>
                    </div>
                  </div>
                  <div className="flex flex-col gap-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-primary"
                      onClick={() => setPreview(item)}
                      title={t('files.preview.view', 'Просмотр')}
                      aria-label={t('files.preview.view', 'Просмотр')}
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-primary"
                      onClick={() => void download(item)}
                      title={t('files.actions.download', 'Скачать')}
                      aria-label={t('files.actions.download', 'Скачать')}
                    >
                      <Download className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-primary"
                      onClick={() => setPropertiesId(item.file.id)}
                      title={t('files.actions.properties', 'Свойства')}
                      aria-label={t('files.actions.properties', 'Свойства')}
                    >
                      <Info className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {preview && (
        <FilePreview
          open
          onOpenChange={(open) => {
            if (!open) closePreview();
          }}
          name={preview.file.name}
          mime={preview.file.mime_type}
          size={preview.file.file_size}
          loadLink={(mode) => linkFor(preview.file.id, mode)}
        />
      )}

      {propertiesId !== null && (
        <FilePropertiesDialog
          fileId={propertiesId}
          open
          onOpenChange={(open) => {
            if (!open) setPropertiesId(null);
          }}
        />
      )}
    </>
  );
}

export default SharedWithMe;
