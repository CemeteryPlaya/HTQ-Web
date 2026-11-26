/**
 * Новый объект и правка объекта (модуль «Объекты», 25.11). Название и код
 * уникальны в компании — занятое сервер отклоняет 409 с текстом, он
 * показывается в форме. Удаления нет: объект закрывают статусом.
 *
 * «Проекты» объекта (26.11) — галочками из «Проектов» компании: объект —
 * площадка проекта, по нему видно, на каком проекте работает человек и
 * откуда куда едет командировка. Набор уходит целиком (`project_refs`).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  createSite, fetchSiteProjectOptions, patchSite, SITE_PROJECT_OPTIONS_KEY,
  type SiteBody, type SiteCard, type SiteStatus,
} from '@/api/sites';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { errorDetail } from '@/lib/apiError';

import { SITE_STATUSES } from './siteStatus';

const K = 'sites.form';
const SELECT = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

interface Props {
  open: boolean;
  /** `null` — новый объект. */
  site: SiteCard | null;
  onClose: () => void;
  onSaved: (site: SiteCard) => void;
}

const EMPTY = { name: '', code: '', region: '', address: '', description: '', status: 'active' as SiteStatus };

export function SiteFormDialog({ open, site, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const [form, setForm] = useState(EMPTY);
  const [refs, setRefs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const options = useQuery({
    queryKey: SITE_PROJECT_OPTIONS_KEY, queryFn: fetchSiteProjectOptions, enabled: open, staleTime: 60_000,
  });
  useEffect(() => {
    if (!open) return;
    setError(null);
    setForm(site ? {
      name: site.name, code: site.code ?? '', region: site.region ?? '', address: site.address ?? '',
      description: site.description ?? '', status: site.status,
    } : EMPTY);
    setRefs((site?.projects ?? []).flatMap((p) => (p.ref ? [p.ref] : [])));
  }, [open, site]);
  const toggle = (ref: string, on: boolean) =>
    setRefs((prev) => (on ? [...prev, ref] : prev.filter((r) => r !== ref)));

  const save = useMutation({
    mutationFn: () => {
      const body: SiteBody = {
        name: form.name.trim(), code: form.code.trim() || null, region: form.region.trim() || null,
        address: form.address.trim() || null, description: form.description.trim(), status: form.status,
        // Проекты — только если выбор был доступен: иначе сервер их не трогает.
        ...(options.data?.available ? { project_refs: refs } : {}),
      };
      return site ? patchSite(site.id, body) : createSite(body);
    },
    onSuccess: (saved) => {
      toast.success(site ? t(`${K}.saved`, 'Объект сохранён') : t(`${K}.created`, 'Объект заведён'));
      onSaved(saved);
    },
    onError: (err) => setError(errorDetail(err) || t('hr.common.unknownError')),
  });

  const field = (name: keyof typeof EMPTY, label: string, hint?: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`site-${name}`}>{label}</Label>
      <Input id={`site-${name}`} value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{site ? site.name : t(`${K}.newTitle`, 'Новый объект')}</DialogTitle>
          <DialogDescription>
            {t(`${K}.description`, 'Объект — место работы людей вне центрального офиса: площадка проекта, вахта, в том числе за границей.')}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => {
          e.preventDefault();
          if (!form.name.trim()) { setError(t(`${K}.nameRequired`, 'Укажите название объекта')); return; }
          setError(null);
          save.mutate();
        }}>
          {field('name', t(`${K}.name`, 'Название'))}
          <div className="grid gap-3 sm:grid-cols-2">
            {field('code', t(`${K}.code`, 'Код'))}
            <div className="grid gap-1.5">
              <Label htmlFor="site-status">{t(`${K}.status`, 'Статус')}</Label>
              <select id="site-status" className={SELECT} value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as SiteStatus })}>
                {SITE_STATUSES.map(([code, fallback]) => (
                  <option key={code} value={code}>{t(`sites.status.${code}`, fallback)}</option>
                ))}
              </select>
            </div>
          </div>
          {field('region', t(`${K}.region`, 'Страна, регион'), t(`${K}.regionHint`, 'Например: Кыргызстан или Павлодарская обл.'))}
          {field('address', t(`${K}.address`, 'Адрес'))}
          <div className="grid gap-1.5">
            <Label id="site-projects-label">{t(`${K}.projects`, 'Проекты')}</Label>
            {options.data && !options.data.available ? (
              <p className="text-xs text-muted-foreground">{options.data.reason}</p>
            ) : options.data && options.data.items.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t(`${K}.noProjects`, '«Проектов» пока нет.')}</p>
            ) : (
              <div role="group" aria-labelledby="site-projects-label"
                className="max-h-40 overflow-y-auto rounded-md border p-2">
                {(options.data?.items ?? []).map((item) => (
                  <label key={item.ref} className="flex items-center gap-2 py-0.5 text-sm">
                    <Checkbox checked={refs.includes(item.ref)}
                      onCheckedChange={(on) => toggle(item.ref, on === true)} />
                    <span className="font-medium tabular-nums">{item.code}</span>
                    <span className="min-w-0 truncate">{item.name}</span>
                  </label>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {t(`${K}.projectsHint`, 'Объект — площадка проекта: по нему видно, на каком проекте работает человек. У «Проекта» без доски задач она заведётся сама.')}
            </p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="site-description">{t(`${K}.notes`, 'Описание')}</Label>
            <Textarea id="site-description" rows={3} value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>{t('common.cancel', 'Отмена')}</Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving', 'Сохранение…') : t('common.save', 'Сохранить')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
