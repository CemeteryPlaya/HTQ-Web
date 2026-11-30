/**
 * «Свойства» файла отдела (спека волны 2, §2.5 п.3): всё о файле и правка
 * описания. Право правки решает сервер (`can_edit` — доступ к папке).
 * Блок «Ссылки и доступы» и «Поделиться» — только при `can_share` (§2.6 п.3):
 * у получателя доступа их нет. Отзыв — в окне «Поделиться».
 */
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Info, Loader2, Share2 } from 'lucide-react';

import { fetchDepartmentFile, updateDepartmentFile } from '@/api/fileManager';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { explainedDetail } from '@/lib/apiError';
import type { DepartmentFileDetail } from '@/types/fileManager';

import ShareFileDialog, { formatShareDay, useShareLabel } from './ShareFileDialog';

export const DESCRIPTION_MAX = 2000;

const UNITS = ['files.unitB', 'files.unitKB', 'files.unitMB', 'files.unitGB'] as const;

export interface FilePropertiesDialogProps {
  fileId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-[9rem_1fr] sm:gap-3">
      <dt className="text-xs text-muted-foreground sm:text-sm">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function FilePropertiesDialog({ fileId, open, onOpenChange }: FilePropertiesDialogProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const shareLabel = useShareLabel();

  const { data: detail, isLoading, isError } = useQuery({
    queryKey: ['department-file', fileId],
    queryFn: () => fetchDepartmentFile(fileId),
    enabled: open,
  });

  const save = useMutation({
    mutationFn: (description: string) => updateDepartmentFile(fileId, { description }),
    onSuccess: (updated: DepartmentFileDetail) => {
      queryClient.setQueryData(['department-file', fileId], updated);
      void queryClient.invalidateQueries({ queryKey: ['department-files'] });
      void queryClient.invalidateQueries({ queryKey: ['department-file', fileId] });
      setDraft(null);
      toast({ title: t('files.properties.saved', 'Описание сохранено') });
    },
    onError: (err: unknown) => {
      toast({
        title: t('files.properties.saveErrorTitle', 'Не удалось сохранить описание'),
        description: explainedDetail(err) || t('files.properties.saveError', 'Попробуйте ещё раз'),
        variant: 'destructive',
      });
    },
  });

  const formatBytes = (bytes: number) => {
    if (!bytes || bytes <= 0) return `0 ${t(UNITS[0])}`;
    const i = Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${parseFloat((bytes / 1024 ** i).toFixed(1))} ${t(UNITS[i])}`;
  };

  const description = draft ?? detail?.description ?? '';
  const tooLong = description.length > DESCRIPTION_MAX;
  const unchanged = !detail || description === detail.description;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setDraft(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Info className="h-5 w-5 text-primary" />
            {t('files.properties.title', 'Свойства файла')}
          </DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-8" role="status">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : isError || !detail ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t('files.properties.loadError', 'Не удалось загрузить свойства файла')}
          </p>
        ) : (
          <div className="min-w-0 space-y-4">
            <dl className="space-y-2.5">
              <Row label={t('files.properties.name', 'Имя')}>{detail.name}</Row>
              <Row label={t('files.properties.type', 'Тип')}>
                {detail.mime_type}
                {detail.extension ? ` · ${detail.extension.toUpperCase()}` : ''}
              </Row>
              <Row label={t('files.properties.size', 'Размер')}>{formatBytes(detail.file_size)}</Row>
              <Row label={t('files.properties.department', 'Отдел')}>{detail.department_name}</Row>
              <Row label={t('files.properties.folder', 'Папка')}>
                {detail.file_folder_name ?? t('files.properties.rootFolder', 'Корень отдела')}
              </Row>
              <Row label={t('files.properties.uploadedBy', 'Загрузил')}>{detail.uploaded_by_name || '—'}</Row>
              <Row label={t('files.properties.uploadedAt', 'Загружен')}>{formatDateTime(detail.created_at)}</Row>
              <Row label={t('files.properties.updatedAt', 'Изменён')}>{formatDateTime(detail.updated_at)}</Row>
            </dl>

            <div className="space-y-1.5">
              {detail.can_edit ? (
                <>
                  <label htmlFor={`file-description-${fileId}`} className="text-sm font-medium text-foreground">
                    {t('files.properties.description', 'Описание')}
                  </label>
                  <Textarea
                    id={`file-description-${fileId}`}
                    value={description}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={3}
                    className="resize-none"
                    aria-invalid={tooLong || undefined}
                  />
                  <p className={`text-right text-xs ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
                    {description.length} / {DESCRIPTION_MAX}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-foreground">{t('files.properties.description', 'Описание')}</p>
                  <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {detail.description || t('files.properties.noDescription', 'Без описания')}
                  </p>
                </>
              )}
            </div>

            {detail.can_share && (
              <section className="space-y-2 border-t pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    {t('files.properties.sharesTitle', 'Ссылки и доступы')}
                  </h3>
                  <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => setShareOpen(true)}>
                    <Share2 className="h-4 w-4" />
                    {t('files.share.action', 'Поделиться')}
                  </Button>
                </div>
                {detail.shares.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('files.share.none', 'Доступов пока нет')}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {detail.shares.map((share) => (
                      <li key={share.id} className="rounded-md bg-muted/40 px-3 py-2 text-sm">
                        <p className="truncate text-foreground">{shareLabel(share)}</p>
                        <p className="text-xs text-muted-foreground">
                          {t('files.share.until', { date: formatShareDay(share.expires_at), defaultValue: 'до {{date}}' })}
                          {' · '}
                          {t('files.share.opens', { n: share.download_count, defaultValue: 'открытий: {{n}}' })}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.close', 'Закрыть')}
          </Button>
          {detail?.can_edit && (
            <Button
              type="button"
              onClick={() => save.mutate(description)}
              disabled={tooLong || unchanged || save.isPending}
              className="gap-2"
            >
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('common.save', 'Сохранить')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      {detail?.can_share && shareOpen && (
        <ShareFileDialog fileId={fileId} fileName={detail.name} open onOpenChange={setShareOpen} />
      )}
    </Dialog>
  );
}

export default FilePropertiesDialog;
