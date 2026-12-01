/**
 * Раздел «Мои шаблоны» страницы автоматизации (волна 4, п.12): свои шаблоны
 * фразой по справочникам ЭТОЙ доски, «Уже есть на доске» (та же фраза у
 * автоматизации того же вида), «Применить» (администратору доски —
 * конструктор раздела вида с `?edit=new&template=<id>`), «Поделиться»
 * ссылкой, «Закрыть ссылку» и «Удалить». Шаблон — личный: правит его только
 * владелец, и только удалением.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Check, Link2, Link2Off, Play, Share2, Trash2 } from 'lucide-react';

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { reportApiError } from '@/lib/apiError';

import { automationUrl, type AutomationSection } from '../boardRoutes';
import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import { AutomationIcon } from './icons';
import { useAutomationRefs, type AutomationRefs } from './refs';
import { sentence } from './render';
import type { Automation, AutomationKind, AutomationTemplate, RefNames } from './types';

const K = 'tasks.automation';

/**
 * Справочники доски плюс имена из снимка шаблона — для полей и шаблонов
 * чек-листов, которых на этой доске нет: шаблон с чужой доски читается
 * «поле «Причина ожидания» значением «Ждём поставщика»», а не «удалено (#1)»
 * и сырой id варианта. Своё поле доски с тем же id остаётся главным, поэтому
 * пометка «Уже есть на доске» от снимка не зависит.
 */
export function withSnapshotNames(refs: AutomationRefs, refNames: RefNames | null | undefined): AutomationRefs {
  const known = new Set(refs.fields.map((field) => field.id));
  const extraFields = Object.entries(refNames?.fields ?? {})
    .filter(([id]) => !known.has(Number(id)))
    .map(([id, field]) => ({
      id: Number(id),
      board_kind: 'department' as const,
      board_id: 0,
      name: field.name,
      type: field.type,
      options: (field.options ?? []).map((option) => ({ id: option.id, name: option.name, color: null })),
      show_on_card: false,
      position: '',
    }));
  const knownTemplates = new Set(refs.templates.map((item) => item.id));
  const extraTemplates = Object.entries(refNames?.templates ?? {})
    .filter(([id]) => !knownTemplates.has(id))
    .map(([id, title]) => ({ id, title, items: [] as string[] }));
  if (!extraFields.length && !extraTemplates.length) return refs;
  return { ...refs, fields: [...refs.fields, ...extraFields], templates: [...refs.templates, ...extraTemplates] };
}

/** Раздел страницы, где живёт автоматизация этого вида. */
const SECTION_OF_KIND: Record<AutomationKind, AutomationSection> = {
  rule: 'rules',
  card_button: 'card-buttons',
  board_button: 'board-buttons',
  due: 'due',
  schedule: 'schedule',
};

interface Props {
  boardKey: SharedBoardKey;
  templates: AutomationTemplate[];
  loading: boolean;
  /** Автоматизации доски — для пометки «Уже есть на доске». */
  automations: Automation[];
  canEdit: boolean;
}

export function TemplatesSection({ boardKey, templates, loading, automations, canEdit }: Props) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState<AutomationTemplate | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: automationKeys.templates() });

  const share = useMutation({
    mutationFn: (item: AutomationTemplate) => automationApi.templates.share(item.id),
    onSuccess: async ({ path }, item) => {
      void refresh();
      // Сервер отдаёт только относительный путь: адрес собирается здесь — за
      // шлюзом серверная цепочка дала бы внутренний хост.
      const url = `${window.location.origin}${path}`;
      try {
        await navigator.clipboard.writeText(url);
        toast.success(item.shared ? t(`${K}.templates.copiedReplaced`) : t(`${K}.templates.copied`));
      } catch {
        // Буфер недоступен (нет разрешения или небезопасный адрес) — ссылка в
        // тосте, чтобы её можно было скопировать руками.
        toast.info(t(`${K}.templates.copyManually`), { description: url, duration: 20_000 });
      }
    },
    onError: (error) => reportApiError(error, t(`${K}.templates.shareError`)),
  });
  const unshare = useMutation({
    mutationFn: (id: number) => automationApi.templates.unshare(id),
    onSuccess: () => {
      void refresh();
      toast.success(t(`${K}.templates.unshared`));
    },
    onError: (error) => reportApiError(error, t(`${K}.templates.shareError`)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => automationApi.templates.remove(id),
    onSuccess: () => { void refresh(); },
    onError: (error) => reportApiError(error, t(`${K}.templates.deleteError`)),
  });

  if (loading) return <Skeleton className="h-40 w-full" />;

  // Фразы — по справочникам доски, когда они загружены (как у готовых сценариев).
  const present = new Set(refs.ready
    ? automations.map((item) => `${item.kind}|${sentence(t, refs, item)}`) : []);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t(`${K}.templates.about`)}</p>
      {templates.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="text-sm text-muted-foreground">{t(`${K}.templates.empty`)}</p>
        </div>
      ) : (
        <ul className="space-y-2" aria-label={t(`${K}.sections.templates`)}>
          {templates.map((item) => {
            const text = sentence(t, withSnapshotNames(refs, item.ref_names), item);
            const already = refs.ready && present.has(`${item.kind}|${sentence(t, refs, item)}`);
            return (
              <li key={item.id} className="rounded-lg border bg-card p-3 shadow-sm">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3">
                  <span className="mt-0.5 w-fit rounded bg-muted p-1.5 text-muted-foreground">
                    <AutomationIcon name={item.icon || (item.kind === 'rule' ? 'zap' : 'play')} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{item.name}</span>
                      <Badge variant="outline">{t(`${K}.sections.${item.kind}`)}</Badge>
                      {item.shared && (
                        <Badge variant="secondary" className="gap-1">
                          <Link2 className="h-3 w-3" />{t(`${K}.templates.sharedBadge`)}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{text}</p>
                    {already && (
                      <span className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
                        <Check className="h-3.5 w-3.5" />{t(`${K}.templates.present`)}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {canEdit && (
                      <Button size="sm" variant="outline" className="h-8 gap-1"
                        aria-label={t(`${K}.templates.applyFor`, { name: item.name })}
                        onClick={() => navigate(
                          `${automationUrl(boardKey, SECTION_OF_KIND[item.kind])}?edit=new&template=${item.id}`,
                        )}>
                        <Play className="h-3.5 w-3.5" />{t(`${K}.templates.apply`)}
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="h-8 w-8"
                      aria-label={t(`${K}.templates.shareFor`, { name: item.name })}
                      title={t(`${K}.templates.share`)}
                      disabled={share.isPending} onClick={() => share.mutate(item)}>
                      <Share2 className="h-4 w-4" />
                    </Button>
                    {item.shared && (
                      <Button size="icon" variant="ghost" className="h-8 w-8"
                        aria-label={t(`${K}.templates.unshareFor`, { name: item.name })}
                        title={t(`${K}.templates.unshare`)}
                        disabled={unshare.isPending} onClick={() => unshare.mutate(item.id)}>
                        <Link2Off className="h-4 w-4" />
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="h-8 w-8"
                      aria-label={t(`${K}.templates.deleteFor`, { name: item.name })}
                      onClick={() => setDeleting(item)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`${K}.templates.deleteTitle`, { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t(`${K}.templates.deleteText`)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(`${K}.cancel`)}</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (deleting) remove.mutate(deleting.id);
              setDeleting(null);
            }}>{t(`${K}.confirmDelete`)}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
