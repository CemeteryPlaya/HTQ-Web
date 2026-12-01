/**
 * Список автоматизаций одного вида: значок, название, фраза «когда …, если …:
 * …», плашка «сломана». Администратор доски включает и выключает, правит,
 * копирует, удаляет и переставляет; остальные только читают (решение U-03).
 * «Сохранить как шаблон» — у каждого смотрящего (волна 4, п.12): шаблон —
 * личная копия, администратором доски для неё быть не нужно.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, ArrowDown, ArrowUp, BookmarkPlus, Copy, Pencil, Plus, Trash2 } from 'lucide-react';

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { reportApiError } from '@/lib/apiError';

import { automationUrl } from '../boardRoutes';
import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import { useAutomationActions } from './hooks';
import { AutomationIcon } from './icons';
import { useAutomationRefs } from './refs';
import { sentence } from './render';
import type { Automation, AutomationKind } from './types';

const K = 'tasks.automation';

/** Окно «Сохранить как шаблон»: имя по умолчанию — имя автоматизации. */
function SaveAsTemplateDialog({ boardKey, automation, onClose }: {
  boardKey: SharedBoardKey;
  automation: Automation | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState(automation?.name ?? '');
  const save = useMutation({
    mutationFn: () => automationApi.templates.fromRule(automation!.id, name.trim()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: automationKeys.templates() });
      toast.success(t(`${K}.templates.saved`), {
        action: {
          label: t(`${K}.templates.openSection`),
          onClick: () => navigate(automationUrl(boardKey, 'templates')),
        },
      });
      onClose();
    },
    onError: (error) => reportApiError(error, t(`${K}.templates.saveError`)),
  });
  return (
    <Dialog open={automation !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t(`${K}.templates.saveAsTitle`)}</DialogTitle>
          <DialogDescription>{t(`${K}.templates.saveAsHint`)}</DialogDescription>
        </DialogHeader>
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) save.mutate();
        }}>
          <Label htmlFor="automation-template-name">{t(`${K}.templates.name`)}</Label>
          <Input id="automation-template-name" maxLength={200} value={name}
            onChange={(event) => setName(event.target.value)} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t(`${K}.cancel`)}</Button>
            <Button type="submit" disabled={!name.trim() || save.isPending}>{t(`${K}.templates.saveButton`)}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface Props {
  boardKey: SharedBoardKey;
  kind: AutomationKind;
  items: Automation[];
  canEdit: boolean;
  onCreate: () => void;
  onEdit: (id: number) => void;
}

export function AutomationList({ boardKey, kind, items, canEdit, onCreate, onEdit }: Props) {
  const { t, i18n } = useTranslation();
  const refs = useAutomationRefs();
  const actions = useAutomationActions(boardKey);
  const [deleting, setDeleting] = useState<Automation | null>(null);
  const [saving, setSaving] = useState<Automation | null>(null);

  const move = (index: number, step: -1 | 1) => {
    const target = index + step;
    if (target < 0 || target >= items.length) return;
    // Как у своих полей: вверх — между соседом выше него и ним, вниз — между
    // соседом ниже и следующим. Соседи — в пределах вида.
    const before = step === -1 ? items[target - 1] ?? null : items[target];
    const after = step === -1 ? items[target] : items[target + 1] ?? null;
    actions.update.mutate({ id: items[index].id, before_id: before?.id ?? null, after_id: after?.id ?? null });
  };

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center">
        <p className="text-sm text-muted-foreground">{t(`${K}.empty.${kind}`)}</p>
        {canEdit
          ? <Button className="mt-4 gap-1" onClick={onCreate}><Plus className="h-4 w-4" />{t(`${K}.create.${kind}`)}</Button>
          : <p className="mt-2 text-xs text-muted-foreground">{t(`${K}.readOnly`)}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {canEdit && (
        <Button className="gap-1" onClick={onCreate}><Plus className="h-4 w-4" />{t(`${K}.create.${kind}`)}</Button>
      )}
      <ul className="space-y-2" aria-label={t(`${K}.sections.${kind}`)}>
        {items.map((item, index) => (
          <li key={item.id} className="rounded-lg border bg-card p-3 shadow-sm">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 rounded bg-muted p-1.5 text-muted-foreground">
                <AutomationIcon name={item.icon || (kind === 'rule' ? 'zap' : 'play')} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{item.name}</span>
                  {item.preset_key && <Badge variant="secondary">{t(`${K}.presetBadge`)}</Badge>}
                  {!item.enabled && !item.broken_reason && <Badge variant="outline">{t(`${K}.disabled`)}</Badge>}
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{sentence(t, refs, item)}</p>
                {kind === 'schedule' && item.enabled && item.next_run_at && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t(`${K}.nextRun`, {
                      when: new Date(item.next_run_at).toLocaleString(i18n.language, {
                        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
                      }),
                    })}
                  </p>
                )}
                {item.broken_reason && (
                  <p className="mt-2 flex items-start gap-1.5 rounded bg-destructive/10 px-2 py-1 text-sm text-destructive">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    {t(`${K}.broken`, { reason: item.broken_reason })}
                  </p>
                )}
              </div>
              <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0"
                aria-label={t(`${K}.templates.saveAs`, { name: item.name })}
                title={t(`${K}.templates.saveAsTitle`)}
                onClick={() => setSaving(item)}><BookmarkPlus className="h-4 w-4" /></Button>
              {canEdit && (
                <div className="flex shrink-0 items-center gap-1">
                  <Switch checked={item.enabled} disabled={Boolean(item.broken_reason) && !item.enabled}
                    aria-label={t(`${K}.toggle`, { name: item.name })}
                    onCheckedChange={(enabled) => actions.update.mutate({ id: item.id, enabled })} />
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t(`${K}.edit`, { name: item.name })}
                    onClick={() => onEdit(item.id)}><Pencil className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t(`${K}.copy`, { name: item.name })}
                    disabled={actions.copy.isPending} onClick={() => actions.copy.mutate(item.id)}>
                    <Copy className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t(`${K}.delete`, { name: item.name })}
                    onClick={() => setDeleting(item)}><Trash2 className="h-4 w-4" /></Button>
                  <div className="flex flex-col">
                    <Button variant="ghost" size="icon" className="h-5 w-6" disabled={index === 0}
                      aria-label={t(`${K}.up`, { name: item.name })} onClick={() => move(index, -1)}>
                      <ArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-5 w-6" disabled={index === items.length - 1}
                      aria-label={t(`${K}.down`, { name: item.name })} onClick={() => move(index, 1)}>
                      <ArrowDown className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!canEdit && <p className="text-xs text-muted-foreground">{t(`${K}.readOnly`)}</p>}

      {/* key: имя по умолчанию — заново у каждой автоматизации. */}
      <SaveAsTemplateDialog key={saving?.id ?? 'none'} boardKey={boardKey} automation={saving}
        onClose={() => setSaving(null)} />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`${K}.deleteTitle`, { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t(`${K}.deleteText`)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(`${K}.cancel`)}</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (deleting) actions.remove.mutate(deleting.id);
              setDeleting(null);
            }}>{t(`${K}.confirmDelete`)}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
