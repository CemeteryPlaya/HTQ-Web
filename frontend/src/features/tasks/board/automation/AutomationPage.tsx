/**
 * Страница автоматизации доски отдела или проекта (этап S5, решение U-01):
 * `/tasks/board/{department|project}/:id/automation/:section?`, как
 * отдельный экран Butler в Trello — слева разделы, справа список или
 * конструктор (`?edit=new|<id>` — перезагрузка его не теряет). Видят все,
 * кто видит доску; правит администратор доски (решение U-03). Этап S5b —
 * команды по сроку и по расписанию, журнал запусков, «Рекомендации» и
 * «Применить шаблон процесса HTQ». Этап S5c — «Готовые сценарии» над списком
 * (`?edit=new&recipe=<id>` — конструктор уже заполнен). Волна 4, п.12 —
 * раздел «Мои шаблоны» и конструктор по шаблону (`?edit=new&template=<id>`;
 * его ставит только «Применить», а любой `openBuilder` снимает).
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Bookmark, CalendarClock, LayoutDashboard, Lightbulb, ListChecks, MousePointerClick, Repeat,
  Wand2, Zap,
} from 'lucide-react';

import { TasksLayout } from '@/components/tasks/TasksLayout';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorStatus } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { automationUrl, boardKeyFromPath, boardUrl, type AutomationSection } from '../boardRoutes';
import { useBoard } from '../hooks/useBoard';
import { EMPTY_FILTERS, type SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import { AutomationBuilder } from './AutomationBuilder';
import { AutomationList } from './AutomationList';
import { AutomationLog } from './AutomationLog';
import { AutomationSuggestions } from './AutomationSuggestions';
import { useBoardAutomations } from './hooks';
import { PresetDialog } from './PresetDialog';
import { RecipeGallery } from './RecipeGallery';
import { AutomationRefsProvider } from './refs';
import { TemplatesSection } from './TemplatesSection';
import type { AutomationKind, AutomationTemplate } from './types';

const K = 'tasks.automation';

interface SectionDef {
  section: AutomationSection;
  icon: typeof Zap;
  /** Раздел-список автоматизаций своего вида; без вида — журнал и подсказки. */
  kind?: AutomationKind;
}

const SECTIONS: readonly SectionDef[] = [
  { section: 'rules', kind: 'rule', icon: Zap },
  { section: 'card-buttons', kind: 'card_button', icon: MousePointerClick },
  { section: 'board-buttons', kind: 'board_button', icon: LayoutDashboard },
  { section: 'due', kind: 'due', icon: CalendarClock },
  { section: 'schedule', kind: 'schedule', icon: Repeat },
  { section: 'log', icon: ListChecks },
  { section: 'suggestions', icon: Lightbulb },
  { section: 'templates', icon: Bookmark },
];

const NO_TEMPLATES: AutomationTemplate[] = [];

export default function AutomationPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const { id } = useParams<{ id?: string }>();
  const key = useMemo(() => boardKeyFromPath(location.pathname, id), [location.pathname, id]);
  if (!key || key.kind === 'personal') {
    return (
      <TasksLayout title={t('tasks.nav.tasks', 'Задачи')}>
        <p className="text-sm text-muted-foreground">{t(`${K}.noBoard`)}</p>
      </TasksLayout>
    );
  }
  return <AutomationScreen key={`${key.kind}:${key.id}`} boardKey={key} />;
}

function AutomationScreen({ boardKey }: { boardKey: SharedBoardKey }) {
  const { t } = useTranslation();
  const { section: raw } = useParams<{ section?: string }>();
  const [params, setParams] = useSearchParams();
  const [presetOpen, setPresetOpen] = useState(false);
  const current = SECTIONS.find((item) => item.section === raw) ?? SECTIONS[0];
  const { data: board, error: boardError } = useBoard(boardKey, EMPTY_FILTERS);
  const { data: automations = [], isLoading } = useBoardAutomations(boardKey);
  const canEdit = Boolean(board?.can.admin);
  const kind = current.kind;
  const items = kind ? automations.filter((item) => item.kind === kind) : [];
  const edit = params.get('edit');
  const recipe = edit === 'new' ? params.get('recipe') : null;
  const template = edit === 'new' ? params.get('template') : null;
  const editing = edit === 'new' ? null : automations.find((item) => String(item.id) === edit) ?? undefined;
  // Свои шаблоны — только там, где они нужны: раздел «Мои шаблоны» и
  // конструктор по шаблону (имена людей шаблона для фраз). На прочих разделах
  // запроса нет вовсе.
  // Условие общее для запроса и для шагов: выключенный запрос react-query
  // всё равно отдаёт данные из кэша, и без него «Правила» после «Моих шаблонов»
  // спрашивали бы людей чужих шаблонов (§2.6 AC-4).
  const needTemplates = current.section === 'templates' || (edit === 'new' && Boolean(template));
  const { data: templates, isLoading: templatesLoading } = useQuery({
    queryKey: automationKeys.templates(),
    queryFn: automationApi.templates.list,
    enabled: needTemplates,
  });
  const extraSteps = needTemplates ? (templates ?? NO_TEMPLATES) : NO_TEMPLATES;

  // `template` живёт до первого openBuilder: «Создать», «Правка», готовый
  // сценарий и закрытие конструктора его снимают — иначе следующий конструктор
  // молча открыл бы прежний шаблон.
  const openBuilder = (value: string | null, recipeId: string | null = null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete('edit'); else next.set('edit', value);
    if (recipeId) next.set('recipe', recipeId); else next.delete('recipe');
    next.delete('template');
    setParams(next, { replace: value === null });
  };

  if (boardError && errorStatus(boardError) === 404) {
    return (
      <TasksLayout title={t('tasks.nav.tasks', 'Задачи')}>
        <p className="text-sm text-muted-foreground">{t('tasks.board.notFound')}</p>
      </TasksLayout>
    );
  }

  let content;
  if (isLoading) {
    content = <Skeleton className="h-40 w-full" />;
  } else if (current.section === 'log') {
    content = <AutomationLog boardKey={boardKey} automations={automations} canEdit={canEdit} />;
  } else if (current.section === 'suggestions') {
    content = <AutomationSuggestions boardKey={boardKey} />;
  } else if (current.section === 'templates') {
    content = (
      <TemplatesSection boardKey={boardKey} templates={extraSteps} loading={templatesLoading}
        automations={automations} canEdit={canEdit} />
    );
  } else if (kind && edit !== null && canEdit && editing !== undefined) {
    content = (
      <AutomationBuilder key={`${edit}:${recipe ?? ''}:${template ?? ''}`} boardKey={boardKey}
        kind={editing?.kind ?? kind} automation={editing} recipeId={recipe} templateId={template}
        onDone={() => openBuilder(null)} />
    );
  } else if (kind) {
    content = (
      <>
        <p className="mb-3 text-sm text-muted-foreground">{t(`${K}.about.${kind}`)}</p>
        {canEdit && (
          <RecipeGallery key={kind} kind={kind} existing={items} expanded={items.length === 0}
            onUse={(recipeId) => openBuilder('new', recipeId)} />
        )}
        <AutomationList boardKey={boardKey} kind={kind} items={items} canEdit={canEdit}
          onCreate={() => openBuilder('new')} onEdit={(itemId) => openBuilder(String(itemId))} />
      </>
    );
  }

  return (
    <TasksLayout title={t('tasks.nav.tasks', 'Задачи')} wide>
      <AutomationRefsProvider boardKey={boardKey} automations={automations} extraSteps={extraSteps}>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex flex-wrap items-center gap-3 border-b pb-3">
            <Link to={boardUrl(boardKey)} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" />{t(`${K}.back`)}
            </Link>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Zap className="h-5 w-5 text-amber-500" />
              {t(`${K}.title`)}{board?.board.title ? ` · ${board.board.title}` : ''}
            </h2>
            {canEdit && (
              <Button variant="outline" size="sm" className="ml-auto gap-1.5" onClick={() => setPresetOpen(true)}>
                <Wand2 className="h-4 w-4" />{t(`${K}.preset.open`)}
              </Button>
            )}
          </div>
          {/* shrink-0: колонка выше прокручивается сама, а сжатая сетка на телефоне
              сплющивала полосу разделов до нуля. */}
          <div data-testid="automation-sections-grid" className="mt-4 grid grid-cols-1 shrink-0 gap-4 md:grid-cols-[200px_minmax(0,1fr)]">
            <nav aria-label={t(`${K}.sectionsLabel`)} className="flex shrink-0 gap-1 overflow-x-auto md:flex-col">
              {SECTIONS.map((item) => {
                const count = item.kind ? automations.filter((a) => a.kind === item.kind).length : 0;
                return (
                  <NavLink key={item.section} to={automationUrl(boardKey, item.section)}
                    className={({ isActive }) => cn(
                      'flex min-h-[44px] shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm md:min-h-0',
                      isActive || item.section === current.section ? 'bg-primary/10 font-medium text-primary'
                        : 'text-muted-foreground hover:bg-muted',
                    )}>
                    <item.icon className="h-4 w-4" />
                    {t(`${K}.sections.${item.kind ?? item.section}`)}
                    {/* Ноль не пишем: пустой раздел скажет о себе сам. */}
                    {count > 0 && <span className="ml-auto text-xs">{count}</span>}
                  </NavLink>
                );
              })}
            </nav>
            <div className="min-w-0 pb-6">{content}</div>
          </div>
        </div>
        {canEdit && <PresetDialog boardKey={boardKey} open={presetOpen} onOpenChange={setPresetOpen} />}
      </AutomationRefsProvider>
    </TasksLayout>
  );
}
