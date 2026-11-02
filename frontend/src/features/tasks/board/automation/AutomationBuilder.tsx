/**
 * Конструктор автоматизации, как Butler в Trello: «Когда» (триггер правила
 * по вкладкам групп каталога или кнопка с названием и значком) → «Если»
 * (необязательные условия) → «Сделать» (действия по вкладкам) → название.
 * Фраза выбирается с уже заполненными полями и правится на месте. Проверку
 * при сохранении делает сервер: ошибка 422 показывается у своего шага.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { errorDetail } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import type { SharedBoardKey } from '../types';
import { useSaveAutomation } from './hooks';
import { AUTOMATION_ICONS, AutomationIcon } from './icons';
import { Phrase } from './Phrase';
import { newStep, phraseSpec, phrasesOf, triggerRole, type Role } from './phrases';
import { useAutomationRefs } from './refs';
import { incomplete, suggestedName } from './render';
import type { Automation, AutomationCatalog, AutomationDraft, AutomationKind, Step } from './types';

const K = 'tasks.automation';
/** Действия, которым нужен «сделавший», — у команд по сроку и расписанию его нет. */
const ACTOR_ACTIONS = new Set(['join_actor', 'watch_actor']);

interface Props {
  boardKey: SharedBoardKey;
  kind: AutomationKind;
  /** Правка; `null` — новая. */
  automation: Automation | null;
  onDone: () => void;
}

function initialDraft(kind: AutomationKind, automation: Automation | null): AutomationDraft {
  if (automation) {
    return {
      kind, name: automation.name, icon: automation.icon, enabled: automation.enabled,
      trigger: automation.trigger, conditions: automation.conditions, actions: automation.actions,
    };
  }
  const trigger: Step = kind === 'board_button' ? { type: 'board_button', cards: { status: null } }
    : kind === 'card_button' ? { type: 'card_button' }
      // Команды (этап S5b): по сроку — день после срока, по расписанию —
      // рабочие дни в 09:00, действия доски.
      : kind === 'due' ? { type: 'due', offset_days: 1, working: false }
        : kind === 'schedule' ? { type: 'schedule', freq: 'weekdays', weekdays: [], day_of_month: null,
          time: '09:00', cards: null }
          : { type: '' };
  const buttonLike = kind === 'card_button' || kind === 'board_button';
  return {
    kind, name: '', icon: buttonLike ? 'play' : '', enabled: true, trigger, conditions: [], actions: [],
  };
}

/** Над доской, а не над карточками: кнопка доски и расписание без колонки. */
function boardLevel(draft: AutomationDraft): boolean {
  return (draft.kind === 'board_button' || draft.kind === 'schedule') && !draft.trigger.cards;
}

function allowedActions(draft: AutomationDraft, catalog: AutomationCatalog): string[] {
  const all = catalog.actions.map((entry) => entry.type);
  if (boardLevel(draft)) return all.filter((type) => catalog.board_actions.includes(type));
  return all.filter((type) => {
    if (type === 'sort_column') return false;
    if (type === 'block') return draft.kind === 'rule' && catalog.move_triggers.includes(draft.trigger.type);
    if (draft.kind === 'due' || draft.kind === 'schedule') return !ACTOR_ACTIONS.has(type);
    return true;
  });
}

/** Группы каталога по порядку: вкладки конструктора. */
function groups(entries: Array<{ type: string; group?: string }>, allowed: string[]): Array<[string, string[]]> {
  const out = new Map<string, string[]>();
  for (const entry of entries) {
    if (!allowed.includes(entry.type)) continue;
    const group = entry.group ?? 'other';
    out.set(group, [...(out.get(group) ?? []), entry.type]);
  }
  return [...out.entries()];
}

interface ServerError {
  message: string;
  path: string | null;
}

function serverError(error: unknown, fallback: string): ServerError {
  const details = (error as { response?: { data?: { details?: { path?: unknown } } } })
    ?.response?.data?.details;
  return {
    message: errorDetail(error) ?? fallback,
    path: typeof details?.path === 'string' ? details.path : null,
  };
}

/** Варианты шагов одной роли с их черновиками: «+» берёт уже заполненную фразу. */
function OptionList({ role, types, onPick, pickLabel }: {
  role: Role;
  types: string[];
  onPick: (step: Step) => void;
  pickLabel: string;
}) {
  const [drafts, setDrafts] = useState<Record<string, Step>>({});
  return (
    <ul className="space-y-1.5">
      {types.map((type) => {
        const spec = phraseSpec(role, type);
        if (!spec) return null;
        const step = drafts[type] ?? newStep(spec);
        return (
          <li key={type} className="flex items-start gap-2 rounded-md border bg-background px-2 py-1.5">
            <Phrase role={role} step={step} mode="edit" className="min-w-0 flex-1 text-sm"
              onChange={(next) => setDrafts((current) => ({ ...current, [type]: next }))} />
            <Button type="button" size="sm" variant="secondary" className="h-7 shrink-0 gap-1 px-2"
              onClick={() => {
                onPick(step);
                setDrafts((current) => ({ ...current, [type]: newStep(spec) }));
              }}>
              <Plus className="h-3.5 w-3.5" />{pickLabel}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function GroupedOptions({ role, entries, allowed, onPick, pickLabel }: {
  role: Role;
  entries: Array<{ type: string; group?: string }>;
  allowed: string[];
  onPick: (step: Step) => void;
  pickLabel: string;
}) {
  const { t } = useTranslation();
  const tabs = groups(entries, allowed);
  if (tabs.length === 0) return null;
  return (
    <Tabs defaultValue={tabs[0][0]}>
      <TabsList className="h-auto flex-wrap justify-start">
        {tabs.map(([group]) => (
          <TabsTrigger key={group} value={group}>{t(`${K}.group.${role}.${group}`)}</TabsTrigger>
        ))}
      </TabsList>
      {tabs.map(([group, types]) => (
        <TabsContent key={group} value={group} className="mt-2">
          <OptionList role={role} types={types} onPick={onPick} pickLabel={pickLabel} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function StepCard({ index, title, hint, children, error }: {
  index: number;
  title: string;
  hint?: string;
  children: ReactNode;
  error?: string | null;
}) {
  return (
    <section className={cn('rounded-lg border bg-card p-4', error && 'border-destructive')}>
      <h3 className="flex items-center gap-2 font-semibold">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">
          {index}
        </span>
        {title}
      </h3>
      {hint && <p className="mt-1 text-sm text-muted-foreground">{hint}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function IconChooser({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="icon" aria-label={t(`${K}.icon`)}>
          <AutomationIcon name={value} />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="grid w-64 grid-cols-6 gap-1 p-2" align="start">
        {Object.keys(AUTOMATION_ICONS).map((name) => (
          <Button key={name} type="button" variant={name === value ? 'secondary' : 'ghost'} size="icon"
            className="h-8 w-8" aria-label={name} onClick={() => { onChange(name); setOpen(false); }}>
            <AutomationIcon name={name} />
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function AutomationBuilder({ boardKey, kind, automation, onDone }: Props) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const catalog = refs.catalog;
  const save = useSaveAutomation(boardKey);
  const [draft, setDraft] = useState<AutomationDraft>(() => initialDraft(kind, automation));
  const [nameTouched, setNameTouched] = useState(Boolean(automation));
  const [changingTrigger, setChangingTrigger] = useState(false);
  const [addingCondition, setAddingCondition] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [error, setError] = useState<ServerError | null>(null);

  const role = triggerRole(kind);
  const hasTrigger = Boolean(draft.trigger.type);
  const suggestion = hasTrigger && draft.actions.length ? suggestedName(t, refs, draft) : '';
  const name = nameTouched ? draft.name : suggestion;
  const allowed = useMemo(() => (catalog ? allowedActions(draft, catalog) : []), [catalog, draft]);
  const conditionTypes = useMemo(() => phrasesOf('condition').map((spec) => spec.type)
    .filter((type) => !((type === 'actor' || type === 'actor_role') && (kind === 'due' || kind === 'schedule'))), [kind]);

  if (!catalog) return <Skeleton className="h-64 w-full" />;

  const update = (patch: Partial<AutomationDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const setCondition = (index: number, step: Step | null) => update({
    conditions: step ? draft.conditions.map((item, i) => (i === index ? step : item))
      : draft.conditions.filter((_, i) => i !== index),
  });
  const setAction = (index: number, step: Step | null) => update({
    actions: step ? draft.actions.map((item, i) => (i === index ? step : item))
      : draft.actions.filter((_, i) => i !== index),
  });
  const moveAction = (index: number, by: -1 | 1) => {
    const next = [...draft.actions];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    update({ actions: next });
  };

  const errorAt = (prefix: string) => (error?.path?.startsWith(prefix) ? error.message : null);
  const stepError = error && !error.path ? error.message : null;

  const submit = () => {
    const missing = (!hasTrigger ? [t(`${K}.builder.needTrigger`)] : [])
      .concat(draft.actions.length === 0 ? [t(`${K}.builder.needAction`)] : []);
    const unfinished = incomplete(role, draft.trigger) && hasTrigger
      || draft.conditions.some((step) => incomplete('condition', step))
      || draft.actions.some((step) => incomplete('action', step));
    if (missing.length || unfinished) {
      setShowMissing(true);
      setError({ message: missing.length ? missing.join(' ') : t(`${K}.builder.fillFields`), path: null });
      return;
    }
    const body: AutomationDraft = { ...draft, name: (name || suggestion).trim() };
    save.mutate({ id: automation?.id ?? null, draft: body }, {
      onSuccess: onDone,
      onError: (failure) => setError(serverError(failure, t(`${K}.errors.save`))),
    });
  };

  const boardOnly = boardLevel(draft);

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <h2 className="text-lg font-semibold">
        {automation ? t(`${K}.builder.editTitle`, { name: automation.name }) : t(`${K}.create.${kind}`)}
      </h2>

      <StepCard index={1} title={t(`${K}.builder.when.${kind}`)} error={errorAt('trigger')}
        hint={kind === 'rule' && !hasTrigger ? t(`${K}.builder.pickTrigger`) : undefined}>
        {kind === 'rule' && hasTrigger && (
          <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-2 py-1.5">
            <Phrase role="trigger" step={draft.trigger} mode="edit" showMissing={showMissing}
              className="min-w-0 flex-1 text-sm" onChange={(trigger) => update({ trigger })} />
            <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0"
              onClick={() => setChangingTrigger((value) => !value)}>
              {changingTrigger ? t(`${K}.cancel`) : t(`${K}.builder.changeTrigger`)}
            </Button>
          </div>
        )}
        {kind === 'rule' && (!hasTrigger || changingTrigger) && (
          <GroupedOptions role="trigger" entries={catalog.triggers} allowed={catalog.triggers.map((e) => e.type)}
            pickLabel={t(`${K}.builder.pick`)}
            onPick={(trigger) => { update({ trigger }); setChangingTrigger(false); }} />
        )}
        {(kind === 'card_button' || kind === 'board_button') && (
          <div className="flex flex-wrap items-center gap-2">
            <IconChooser value={draft.icon} onChange={(icon) => update({ icon })} />
            <Input className="max-w-xs" aria-label={t(`${K}.builder.buttonName`)} maxLength={60}
              placeholder={suggestion || t(`${K}.builder.buttonName`)} value={name}
              onChange={(event) => { setNameTouched(true); update({ name: event.target.value }); }} />
          </div>
        )}
        {(kind === 'board_button' || kind === 'due' || kind === 'schedule') && (
          <Phrase role="kind" step={draft.trigger} mode="edit" className="text-sm"
            onChange={(trigger) => update({
              trigger,
              // Без колонки (действия доски) условий нет; у команды по сроку
              // колонки нет вовсе — она всегда над карточкой.
              conditions: kind === 'due' || trigger.cards ? draft.conditions : [],
            })} />
        )}
      </StepCard>

      {!boardOnly && (
        <StepCard index={2} title={t(`${K}.builder.if`)} hint={t(`${K}.builder.ifHint`)} error={errorAt('conditions')}>
          {draft.conditions.map((step, index) => (
            <div key={index} className={cn('flex items-start gap-2 rounded-md border bg-muted/40 px-2 py-1.5',
              error?.path?.startsWith(`conditions.${index}`) && 'border-destructive')}>
              <Phrase role="condition" step={step} mode="edit" showMissing={showMissing}
                className="min-w-0 flex-1 text-sm" onChange={(next) => setCondition(index, next)} />
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0"
                aria-label={t(`${K}.builder.removeCondition`)} onClick={() => setCondition(index, null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {addingCondition ? (
            <div className="space-y-2">
              <OptionList role="condition" types={conditionTypes} pickLabel={t(`${K}.builder.add`)}
                onPick={(step) => { update({ conditions: [...draft.conditions, step] }); setAddingCondition(false); }} />
              <Button type="button" variant="ghost" size="sm" onClick={() => setAddingCondition(false)}>
                {t(`${K}.cancel`)}
              </Button>
            </div>
          ) : draft.conditions.length < catalog.limits.conditions && (
            <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => setAddingCondition(true)}>
              <Plus className="h-4 w-4" />{t(`${K}.builder.addCondition`)}
            </Button>
          )}
        </StepCard>
      )}

      <StepCard index={boardOnly ? 2 : 3} title={t(`${K}.builder.then`)} error={errorAt('actions')}
        hint={boardOnly ? t(`${K}.builder.boardActionsHint`) : undefined}>
        {draft.actions.length > 0 && (
          <ol className="space-y-1.5">
            {draft.actions.map((step, index) => (
              <li key={index} className={cn('flex items-start gap-2 rounded-md border bg-muted/40 px-2 py-1.5',
                error?.path?.startsWith(`actions.${index}`) && 'border-destructive')}>
                <span className="mt-1 w-5 shrink-0 text-right text-xs text-muted-foreground">{index + 1}.</span>
                <Phrase role="action" step={step} mode="edit" showMissing={showMissing}
                  className="min-w-0 flex-1 text-sm" onChange={(next) => setAction(index, next)} />
                <div className="flex shrink-0 items-center">
                  <Button type="button" variant="ghost" size="icon" className="h-7 w-7" disabled={index === 0}
                    aria-label={t(`${K}.builder.actionUp`)} onClick={() => moveAction(index, -1)}>
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-7 w-7"
                    disabled={index === draft.actions.length - 1}
                    aria-label={t(`${K}.builder.actionDown`)} onClick={() => moveAction(index, 1)}>
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-7 w-7"
                    aria-label={t(`${K}.builder.removeAction`)} onClick={() => setAction(index, null)}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        )}
        {draft.actions.length < catalog.limits.actions && (
          <GroupedOptions role="action" entries={catalog.actions} allowed={allowed}
            pickLabel={t(`${K}.builder.add`)}
            onPick={(step) => update({ actions: [...draft.actions, step] })} />
        )}
      </StepCard>

      <StepCard index={boardOnly ? 3 : 4} title={t(`${K}.builder.nameStep`)}>
        {kind === 'rule' || kind === 'due' || kind === 'schedule' ? (
          <div className="space-y-1">
            <Label htmlFor="automation-name">{t(`${K}.builder.name`)}</Label>
            <Input id="automation-name" maxLength={200} value={name} placeholder={suggestion}
              onChange={(event) => { setNameTouched(true); update({ name: event.target.value }); }} />
            {!nameTouched && suggestion && <p className="text-xs text-muted-foreground">{t(`${K}.builder.nameHint`)}</p>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t(`${K}.builder.buttonNameHint`)}</p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
          {t(`${K}.builder.enabled`)}
        </label>
      </StepCard>

      {stepError && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{stepError}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>{t(`${K}.cancel`)}</Button>
        <Button type="submit" disabled={save.isPending}>{t(`${K}.builder.save`)}</Button>
      </div>
    </form>
  );
}
