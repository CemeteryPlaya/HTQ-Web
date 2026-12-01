/**
 * Страница общего шаблона автоматизации `/tasks/automation/shared/:token`
 * (волна 4, п.12; спека §2.6 п.5, п.7). Ссылку коллеге выдаёт владелец
 * шаблона в «Моих шаблонах»; открыть её может только вошедший участник той же
 * компании. Страница показывает имя, вид, автора и фразу шаг за шагом —
 * по снимку имён из ответа (`ref_names`), а не по справочникам доски: доску-
 * источник получатель может не видеть, поэтому запросов к её настройкам,
 * полям и автоматизациям нет. «Сохранить себе» кладёт копию в «Мои шаблоны».
 *
 * Сырой токен живёт только в адресе страницы и пути запроса: в хранилище
 * браузера он не пишется, в консоль общего клиента и в телеметрию уходит под
 * маской (`maskSecretUrl`). Страница — не доска: в «последнюю доску»
 * (`rememberBoard`) её адрес не попадает.
 */
import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BookmarkPlus, Link2Off, UserRound } from 'lucide-react';

import { fetchLabels } from '@/api/tasks';
import { TasksLayout } from '@/components/tasks/TasksLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorStatus, reportApiError } from '@/lib/apiError';
import { TASK_STATUS, TASK_STATUS_ORDER } from '@/lib/tasks/status';
import type { Label } from '@/types/tasks';

import { automationApi, automationKeys } from './api';
import { AutomationIcon } from './icons';
import { triggerRole } from './phrases';
import { personIds, useCatalog, type AutomationRefs } from './refs';
import { capitalize, stepText } from './render';
import type { AutomationCatalog, RefNames, SharedTemplate } from './types';

const K = 'tasks.automation';

/**
 * Справочники фраз по снимку имён шаблона: поля и их варианты, шаблоны
 * чек-листов — из `ref_names`; колонки — по умолчанию (настроек доски нет);
 * метки компании и люди — из своих запросов. Служебные поля определения поля
 * (`board_*`, `position`) фразы не читают.
 */
export function refsFromSnapshot(refNames: RefNames | null | undefined, { labels, people, catalog, t }: {
  labels: Label[];
  people: ReadonlyMap<number, string>;
  catalog: AutomationCatalog | undefined;
  t: TFunction;
}): AutomationRefs {
  const fields = Object.entries(refNames?.fields ?? {}).map(([id, field]) => ({
    id: Number(id),
    board_kind: 'department' as const,
    board_id: 0,
    name: field.name,
    type: field.type,
    options: (field.options ?? []).map((option) => ({ id: option.id, name: option.name, color: null })),
    show_on_card: false,
    position: '',
  }));
  const templates = Object.entries(refNames?.templates ?? {})
    .map(([id, title]) => ({ id, title, items: [] as string[] }));
  return {
    columns: TASK_STATUS_ORDER.map((status) => ({
      status, title: t(TASK_STATUS[status].labelKey, status), hidden: false,
    })),
    labels,
    fields,
    templates,
    people,
    fieldOps: catalog?.field_ops ?? {},
    variables: catalog?.variables ?? [],
    catalog,
    ready: Boolean(catalog),
    rememberPerson: () => undefined,
  };
}

export default function SharedTemplatePage() {
  const { t } = useTranslation();
  const { token = '' } = useParams<{ token: string }>();
  const queryClient = useQueryClient();

  const shared = useQuery({
    queryKey: automationKeys.sharedTemplate(token),
    queryFn: () => automationApi.templates.shared(token),
    enabled: token !== '',
    retry: false,
  });
  const template = shared.data;
  const { data: catalog, isPending: catalogPending } = useCatalog();
  const { data: labels = [], isPending: labelsPending } = useQuery({ queryKey: ['hr-labels'], queryFn: fetchLabels });
  const ids = useMemo(() => (template ? personIds([template]) : []), [template]);
  const { data: known = [], isPending: knownPending } = useQuery({
    queryKey: ['tasks', 'people', 'ids', ids.join(',')],
    queryFn: () => automationApi.people(ids),
    enabled: ids.length > 0,
  });

  const copy = useMutation({
    mutationFn: () => automationApi.templates.copyShared(token),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: automationKeys.templates() });
      toast.success(t(`${K}.shared.copied`));
    },
    onError: (error) => reportApiError(error, t(`${K}.shared.copyError`)),
  });

  const refs = useMemo(() => {
    const people = new Map<number, string>();
    for (const person of known) people.set(person.id, person.full_name || person.email);
    return refsFromSnapshot(template?.ref_names, { labels, people, catalog, t });
  }, [template, labels, known, catalog, t]);

  const title = t('tasks.nav.tasks', 'Задачи');
  const loading = shared.isPending || catalogPending || labelsPending || (ids.length > 0 && knownPending);

  if (shared.isError) {
    // Любая нерабочая ссылка — один и тот же 404: закрыли, перевыпустили,
    // чужая компания, опечатка.
    const gone = errorStatus(shared.error) === 404;
    return (
      <TasksLayout title={title}>
        <div className="rounded-lg border border-dashed p-8 text-center">
          <Link2Off className="mx-auto mb-2 h-8 w-8 text-muted-foreground opacity-60" />
          <p className="text-sm text-muted-foreground">
            {gone ? t(`${K}.shared.gone`) : t(`${K}.shared.loadError`)}
          </p>
        </div>
      </TasksLayout>
    );
  }

  if (loading || !template) {
    return (
      <TasksLayout title={title}>
        <Skeleton className="h-48 w-full" />
      </TasksLayout>
    );
  }

  return (
    <TasksLayout title={title}>
      <SharedTemplateCard template={template} refs={refs} copying={copy.isPending}
        onCopy={() => copy.mutate()} />
    </TasksLayout>
  );
}

function SharedTemplateCard({ template, refs, copying, onCopy }: {
  template: SharedTemplate;
  refs: AutomationRefs;
  copying: boolean;
  onCopy: () => void;
}) {
  const { t } = useTranslation();
  const role = triggerRole(template.kind);
  const showTrigger = template.kind !== 'card_button' && Boolean(template.trigger?.type);
  return (
    <section className="mx-auto max-w-3xl space-y-4 rounded-lg border bg-card p-5 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <span className="w-fit rounded bg-muted p-2 text-muted-foreground">
          <AutomationIcon name={template.icon || (template.kind === 'rule' ? 'zap' : 'play')} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t(`${K}.shared.heading`)}
          </p>
          <h2 className="text-lg font-semibold">{template.name}</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="outline">{t(`${K}.sections.${template.kind}`)}</Badge>
            {template.owner_name && (
              <span className="inline-flex items-center gap-1">
                <UserRound className="h-3.5 w-3.5" />
                {t(`${K}.shared.author`, { name: template.owner_name })}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-3 text-sm">
        {showTrigger && (
          <div>
            <p className="text-xs font-semibold text-muted-foreground">{t(`${K}.shared.when`)}</p>
            <p>{capitalize(stepText(t, refs, role, template.trigger))}</p>
          </div>
        )}
        {template.conditions.length > 0 && (
          <div>
            <p className="text-xs font-semibold text-muted-foreground">{t(`${K}.shared.if`)}</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {template.conditions.map((step, index) => (
                <li key={index}>{stepText(t, refs, 'condition', step)}</li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <p className="text-xs font-semibold text-muted-foreground">{t(`${K}.shared.then`)}</p>
          <ol className="list-decimal space-y-0.5 pl-5">
            {template.actions.map((step, index) => (
              <li key={index}>{stepText(t, refs, 'action', step)}</li>
            ))}
          </ol>
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground">
          {template.is_own ? t(`${K}.shared.own`) : t(`${K}.shared.hint`)}
        </p>
        <Button className="gap-1.5" disabled={copying} onClick={onCopy}>
          <BookmarkPlus className="h-4 w-4" />{t(`${K}.shared.save`)}
        </Button>
      </div>
    </section>
  );
}
