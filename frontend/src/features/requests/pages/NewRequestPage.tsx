/** /requests/new — Lark-style catalog: pick a form from the grid, then fill
 *  it in and save-as-draft or submit for approval. */

import { useMemo, useState } from 'react';
import { ArrowLeft, FileText, Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

import { requestsApi } from '@/api/requests';
import { RequestsLayout } from '@/features/requests/RequestsLayout';
import { FormRenderer } from '@/features/requests/components/FormRenderer';
import { useTemplate, useTemplates, useTemplateVersion } from '@/features/requests/hooks';
import { blockedByRequired } from '@/features/requests/requiredFields';
import { usePermissions } from '@/hooks/usePermissions';
import type { FormTemplate } from '@/features/requests/types';
import { useTranslation } from 'react-i18next';

function CatalogCard({ t, onPick }: { t: FormTemplate; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="flex items-center gap-3 rounded-xl border bg-card/70 p-4 text-left shadow-[var(--shadow-soft)] transition-colors hover:bg-muted/40"
    >
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white"
        style={{ backgroundColor: t.color || '#3b82f6' }}
      >
        <FileText className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{t.name}</span>
        {t.description && (
          <span className="block truncate text-xs text-muted-foreground">{t.description}</span>
        )}
      </span>
    </button>
  );
}


export default function NewRequestPage() {
  const { t } = useTranslation();
  // Тот же признак, что у RequestsLayout: «администратор» здесь — уровень
  // модуля approvals, а не строка роли.
  const isAdmin = usePermissions().atLeast('approvals', 'admin');
  const navigate = useNavigate();
  const templates = useTemplates(null);
  const [tplId, setTplId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);

  const tpl = useTemplate(tplId);
  const ver = useTemplateVersion(tplId, tpl.data?.current_version_id ?? null);
  /** Почему отправлять рано: незаполненные обязательные поля. `null` — можно. */
  const blocked = blockedByRequired(ver.data?.schema_json, values);

  const activeTemplates = useMemo(
    () => (templates.data ?? []).filter((t) => t.is_active && t.current_version_id != null),
    [templates.data],
  );
  const filtered = useMemo(
    () => activeTemplates.filter((t) => t.name.toLowerCase().includes(search.trim().toLowerCase())),
    [activeTemplates, search],
  );

  async function persistAndOptionallySubmit(submitAfter: boolean) {
    if (!tplId) return;
    setBusy(true);
    try {
      const draft = await requestsApi.instances.create({
        template_id: tplId,
        title: title || undefined,
        form_values: values,
      });
      if (submitAfter) {
        try {
          // Ответ — карточка процесса signoff; заявка та же, что создали.
          await requestsApi.instances.submit(draft.id);
          toast.success(t('requests.new.submitted', { code: draft.code }));
          navigate(`/requests/${draft.id}`);
          return;
        } catch (e: any) {
          toast.error(e?.response?.data?.detail ?? t('requests.new.submitError'));
          navigate(`/requests/${draft.id}`);
          return;
        }
      }
      toast.success(t('requests.new.draftSaved'));
      navigate(`/requests/${draft.id}`);
    } catch (e: any) {
      toast.error(e?.response?.data?.detail ?? e?.message ?? t('requests.new.createError'));
    } finally {
      setBusy(false);
    }
  }

  // ─── Catalog view — pick a form ─────────────────────────────────────────
  if (tplId == null) {
    return (
      <RequestsLayout title={t('requests.new.title')} subtitle={t('requests.new.subtitle')}>
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('requests.new.searchForm')}
            className="pl-9"
          />
        </div>

        {templates.isLoading ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-20" />)}
          </div>
        ) : filtered.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-muted-foreground">
              {activeTemplates.length === 0
                // «Создайте шаблон» — совет только для тех, у кого есть такая
                // страница: /requests/templates закрыт ролью admin, и
                // рядовому сотруднику этот текст обещал недоступное.
                ? (isAdmin ? t('requests.new.noFormsAdmin') : t('requests.new.noFormsEmployee'))
                : t('messenger.search.empty')}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            <div className="text-sm uppercase tracking-[0.2em] text-muted-foreground">{t('requests.new.allRequests')}</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((t) => (
                <CatalogCard
                  key={t.id}
                  t={t}
                  onPick={() => { setTplId(t.id); setValues({}); setTitle(''); }}
                />
              ))}
            </div>
          </div>
        )}
      </RequestsLayout>
    );
  }

  // ─── Fill view — the chosen form ────────────────────────────────────────
  return (
    <RequestsLayout
      title={tpl.data?.name ?? t('requests.new.newRequest')}
      subtitle={t('requests.new.fillForm')}
      actions={
        <Button variant="outline" onClick={() => setTplId(null)}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          {t('requests.new.backToForms')}
        </Button>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>{t('requests.new.titleLabel')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-1.5">
            <Label htmlFor="title">{t('requests.new.titleLabel')}</Label>
            <Input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('requests.new.titlePlaceholder')}
            />
          </div>
        </CardContent>
      </Card>

      {ver.isLoading && <Skeleton className="h-40" />}
      {ver.data && (
        <Card>
          <CardHeader>
            <CardTitle>{t('requests.builder.fields')}</CardTitle>
          </CardHeader>
          <CardContent>
            <FormRenderer schema={ver.data.schema_json} values={values} onChange={setValues} />
          </CardContent>
        </Card>
      )}

      {ver.data && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy} onClick={() => persistAndOptionallySubmit(false)}>
              {t('requests.new.saveDraft')}
            </Button>
            {/* Черновик сохраняется всегда, отправка — только заполненной
                формой: незаполненное обязательное поле иначе всплыло бы
                422-й ошибкой уже ПОСЛЕ нажатия. */}
            <Button disabled={busy || blocked !== null} onClick={() => persistAndOptionallySubmit(true)}
                    title={blocked ?? undefined}>
              {t('requests.new.submit')}
            </Button>
          </div>
          {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
        </div>
      )}
    </RequestsLayout>
  );
}
