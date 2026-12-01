/**
 * Поле выбора места фразы в конструкторе (`Phrase mode="edit"`): колонка,
 * метка, человек, люди, своё поле, его операция и значение, шаблон чек-листа,
 * число, текст, время, дни недели, вариант, «над чем» кнопки доски и срок.
 * Меняет шаг целиком: выбор поля сбрасывает операцию и значение.
 *
 * У необязательного места, помеченного черновиком шаблона (`__required`,
 * волна 4, п.12), рядом — кнопка «Оставить: <пусто>»: пусто там законно, но
 * выбрать его надо сознательно — она ставит пустое значение и снимает пометку.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Braces, Plus, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DateInput } from '@/components/ui/date-input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import { cardKeys, peopleApi } from '../card/api';
import type { PersonOption } from '../card/types';
import { fieldTypesFor, isMarked, unmark, type Params, type PhraseSpec, type Slot } from './phrases';
import { useAutomationRefs, type AutomationRefs } from './refs';
import { choiceLabel, fieldOpLabel, personName, weekdayLabel } from './render';
import type { Step } from './types';

const ANY = '__any';
const K = 'tasks.automation';
/** Приоритеты задачи — от высшего к низшему, как в окне карточки. */
const PRIORITIES = ['critical', 'high', 'medium', 'low', 'trivial'] as const;
const TRIGGER = 'h-7 w-auto min-w-[6rem] max-w-[16rem] gap-1 px-2 text-sm';

/** Пустое обязательное место: `hint` — янтарная подсказка сразу после
 * добавления шага, `error` — красная рамка после попытки сохранить (этап S5c). */
export type Missing = false | 'hint' | 'error';

function missingBorder(missing: Missing | undefined) {
  return missing === 'error' ? 'border-destructive' : missing === 'hint' && 'border-amber-500';
}

function missingRing(missing: Missing | undefined) {
  return missing === 'error' ? 'rounded ring-1 ring-destructive'
    : missing === 'hint' && 'rounded ring-1 ring-amber-500';
}

interface Props {
  spec: PhraseSpec;
  slot: Slot;
  step: Step;
  onChange: (step: Step) => void;
  invalid?: Missing;
}

function useDebounced(value: string, delay = 250): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** Варианты `choice` с учётом поля: у не-даты «сегодня» и «через N дней»
 * не бывает, без полей-дат нет «из поля». */
function choicesFor(spec: PhraseSpec, slot: Slot, step: Params, refs: AutomationRefs) {
  const all = slot.choices ?? [];
  const fieldType = refs.fields.find((field) => field.id === step.field_id)?.type;
  if (spec.type === 'set_field' && slot.name === 'mode' && fieldType !== 'date') {
    return all.filter((choice) => choice === 'value');
  }
  if (spec.type === 'set_due' && slot.name === 'mode'
    && !refs.fields.some((field) => field.type === 'date')) {
    return all.filter((choice) => choice !== 'field');
  }
  if (spec.type === 'sort_column' && slot.name === 'by' && refs.fields.length === 0) {
    return all.filter((choice) => choice !== 'field');
  }
  return all;
}

function NoOptions({ text }: { text: string }) {
  return <span className="rounded border border-dashed px-2 py-0.5 text-xs text-muted-foreground">{text}</span>;
}

/** Подпись пустого варианта места для «Оставить: …». */
function keepEmptyLabel(t: TFunction, slot: Slot): string {
  if (slot.kind === 'labels') return t(`${K}.keepEmpty.labels`);
  if (slot.kind === 'people') return t(`${K}.keepEmpty.people`);
  return slot.any ? t(`${K}.${slot.any}`) : t(`${K}.placeholder`);
}

export function SlotEditor(props: Props) {
  const { t } = useTranslation();
  const { slot, step, onChange } = props;
  // Пометка на месте без `optional` значит одно — выбрать заново; пустого
  // варианта у такого места нет.
  if (!slot.optional || !isMarked(step, slot.name)) return <SlotInput {...props} />;
  const empty = slot.kind === 'labels' || slot.kind === 'people' ? [] : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <SlotInput {...props} />
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs"
        onClick={() => onChange(unmark({ ...step, [slot.name]: empty }, slot.name))}>
        {t(`${K}.keepEmpty.button`, { value: keepEmptyLabel(t, slot) })}
      </Button>
    </span>
  );
}

function SlotInput({ spec, slot, step, onChange, invalid }: Props) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const value = step[slot.name];
  const set = (patch: Params) => onChange({ ...step, ...patch });
  const label = t(`${K}.slot.${slot.kind}`);
  const triggerClass = cn(TRIGGER, missingBorder(invalid));

  switch (slot.kind) {
    case 'choice': {
      const choices = choicesFor(spec, slot, step, refs);
      return (
        <Select value={String(value)} onValueChange={(raw) => {
          const next = choices.find((choice) => String(choice) === raw);
          set({ [slot.name]: next });
        }}>
          <SelectTrigger className={triggerClass} aria-label={label}><SelectValue /></SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={String(choice)} value={String(choice)}>
                {choiceLabel(t, spec, slot, choice, step) || '—'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case 'multiChoice': {
      const picked = Array.isArray(value) ? value.map(String) : [];
      const choices = slot.choices ?? [];
      return (
        <ToggleGroup type="multiple" size="sm" aria-label={label} value={picked}
          className={cn('flex-wrap justify-start', picked.length === 0 && missingRing(invalid))}
          onValueChange={(next) => set({ [slot.name]: choices.filter((choice) => next.includes(String(choice))) })}>
          {choices.map((choice) => (
            <ToggleGroupItem key={String(choice)} value={String(choice)} className="h-7 px-2 text-xs">
              {choiceLabel(t, spec, slot, choice, step)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      );
    }
    case 'priority':
      return (
        <Select value={value ? String(value) : slot.optional ? ANY : undefined}
          onValueChange={(raw) => set({ [slot.name]: raw === ANY ? null : raw })}>
          <SelectTrigger className={triggerClass} aria-label={label}>
            <SelectValue placeholder={t(`${K}.pick.priority`)} />
          </SelectTrigger>
          <SelectContent>
            {slot.optional && <SelectItem value={ANY}>{t(`${K}.${slot.any}`)}</SelectItem>}
            {PRIORITIES.map((priority) => (
              <SelectItem key={priority} value={priority}>{t(`${K}.priority.${priority}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case 'labels':
      return <LabelsPicker value={Array.isArray(value) ? (value as number[]) : []}
        onChange={(ids) => set({ [slot.name]: ids })} />;
    case 'column': {
      const columns = refs.columns.filter((column) => !slot.statuses || slot.statuses.includes(column.status));
      return (
        <Select value={value ? String(value) : slot.optional ? ANY : undefined}
          onValueChange={(raw) => set({ [slot.name]: raw === ANY ? null : raw })}>
          <SelectTrigger className={triggerClass} aria-label={label}>
            <SelectValue placeholder={t(`${K}.pick.column`)} />
          </SelectTrigger>
          <SelectContent>
            {slot.optional && <SelectItem value={ANY}>{t(`${K}.${slot.any}`)}</SelectItem>}
            {columns.map((column) => (
              <SelectItem key={column.status} value={column.status}>
                {column.title}{column.hidden ? ` ${t(`${K}.hiddenColumn`)}` : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case 'label': {
      if (refs.labels.length === 0 && !slot.optional) return <NoOptions text={t(`${K}.empty.labels`)} />;
      return (
        <Select value={value ? String(value) : slot.optional ? ANY : undefined}
          onValueChange={(raw) => set({ [slot.name]: raw === ANY ? null : Number(raw) })}>
          <SelectTrigger className={triggerClass} aria-label={label}>
            <SelectValue placeholder={t(`${K}.pick.label`)} />
          </SelectTrigger>
          <SelectContent>
            {slot.optional && <SelectItem value={ANY}>{t(`${K}.${slot.any}`)}</SelectItem>}
            {refs.labels.map((item) => (
              <SelectItem key={item.id} value={String(item.id)}>
                <span className="inline-flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: item.color }} />
                  {item.name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case 'field': {
      const types = fieldTypesFor(slot.fieldUse);
      const fields = refs.fields.filter((field) => !types || types.includes(field.type));
      if (fields.length === 0) return <NoOptions text={t(`${K}.empty.fields`)} />;
      return (
        <Select value={value ? String(value) : undefined} onValueChange={(raw) => {
          const field = fields.find((item) => String(item.id) === raw);
          const patch: Params = { field_id: Number(raw) };
          if ('op' in step) {
            const scope = slot.fieldUse === 'condition' ? 'condition' : 'trigger';
            patch.op = field ? refs.fieldOps[field.type]?.[scope]?.[0] ?? 'set' : 'set';
          }
          if ('value' in step) patch.value = field?.type === 'checkbox' && spec.type === 'set_field' ? true : null;
          if (spec.type === 'set_field') patch.mode = 'value';
          set(patch);
        }}>
          <SelectTrigger className={triggerClass} aria-label={label}>
            <SelectValue placeholder={t(`${K}.pick.field`)} />
          </SelectTrigger>
          <SelectContent>
            {fields.map((field) => (
              <SelectItem key={field.id} value={String(field.id)}>{field.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case 'fieldOp': {
      const field = refs.fields.find((item) => item.id === step.field_id);
      const scope = slot.fieldUse === 'condition' ? 'condition' : 'trigger';
      const ops = field ? refs.fieldOps[field.type]?.[scope] ?? [] : [];
      return (
        <Select value={value ? String(value) : undefined} disabled={!field}
          onValueChange={(raw) => set({ op: raw, value: null })}>
          <SelectTrigger className={triggerClass} aria-label={label}>
            <SelectValue placeholder={t(`${K}.placeholder`)} />
          </SelectTrigger>
          <SelectContent>
            {ops.map((op) => <SelectItem key={op} value={op}>{fieldOpLabel(t, spec, op)}</SelectItem>)}
          </SelectContent>
        </Select>
      );
    }
    case 'fieldValue':
      return <FieldValueEditor step={step} onChange={onChange} invalid={invalid} />;
    case 'template': {
      if (refs.templates.length === 0) return <NoOptions text={t(`${K}.empty.templates`)} />;
      return (
        <Select value={value ? String(value) : ANY} onValueChange={(raw) => {
          const template = refs.templates.find((item) => item.id === raw);
          const patch: Params = { template_id: raw === ANY ? null : raw };
          if (template && !String(step.title ?? '').trim()) patch.title = template.title;
          set(patch);
        }}>
          <SelectTrigger className={triggerClass} aria-label={label}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{t(`${K}.${slot.any}`)}</SelectItem>
            {refs.templates.map((item) => (
              <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case 'number':
      return (
        <Input type="number" inputMode="numeric" aria-label={label} min={slot.min} max={slot.max}
          className={cn('h-7 w-24 px-2 text-sm', missingBorder(invalid))}
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(event) => {
            const raw = event.target.value;
            set({ [slot.name]: raw === '' ? null : Number(raw) });
          }} />
      );
    case 'time':
      return (
        <Input type="time" aria-label={label} className="h-7 w-28 px-2 text-sm"
          value={String(value ?? '09:00')} onChange={(event) => set({ [slot.name]: event.target.value })} />
      );
    case 'weekdays': {
      const days = Array.isArray(value) ? value.map(String) : [];
      return (
        <ToggleGroup type="multiple" size="sm" aria-label={label} value={days}
          onValueChange={(next) => set({ [slot.name]: next.map(Number).sort((a, b) => a - b) })}>
          {[1, 2, 3, 4, 5, 6, 7].map((day) => (
            <ToggleGroupItem key={day} value={String(day)} className="h-7 px-2 text-xs">
              {weekdayLabel(t, day)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      );
    }
    case 'scope': {
      const scope = value as { status?: string | null } | null | undefined;
      const current = !scope ? 'board' : scope.status ? `column:${scope.status}` : 'all';
      return (
        <Select value={current} onValueChange={(raw) => {
          if (raw === 'board') set({ cards: null });
          else if (raw === 'all') set({ cards: { status: null } });
          else set({ cards: { status: raw.slice('column:'.length) } });
        }}>
          <SelectTrigger className={cn(TRIGGER, 'max-w-[20rem]')} aria-label={label}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="board">{t(`${K}.scope.board`)}</SelectItem>
            <SelectItem value="all">{t(`${K}.scope.all`)}</SelectItem>
            {refs.columns.map((column) => (
              <SelectItem key={column.status} value={`column:${column.status}`}>
                {t(`${K}.scope.column`, { value: column.title })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case 'dueOffset':
      return <DueOffsetEditor step={step} onChange={onChange} />;
    case 'person':
      return <PersonPicker value={typeof value === 'number' ? value : null} invalid={invalid}
        optionalText={slot.optional ? t(`${K}.${slot.any}`) : null}
        onChange={(id) => set({ [slot.name]: id })} />;
    case 'people':
      return <PeoplePicker value={Array.isArray(value) ? (value as number[]) : []} invalid={invalid}
        onChange={(ids) => set({ [slot.name]: ids })} />;
    case 'longText':
      return (
        <span className="flex w-full items-start gap-1">
          <Textarea aria-label={label} rows={2} className={cn('min-h-[2.5rem] flex-1 text-sm', missingBorder(invalid))}
            value={String(value ?? '')} onChange={(event) => set({ [slot.name]: event.target.value })} />
          {slot.variables && <VariablesMenu onPick={(name) => set({ [slot.name]: `${String(value ?? '')}{${name}}` })} />}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1">
          <Input aria-label={label} className={cn('h-7 w-48 px-2 text-sm', missingBorder(invalid))}
            placeholder={slot.optional ? t(`${K}.${slot.any}`) : ''}
            value={String(value ?? '')}
            onChange={(event) => {
              const raw = event.target.value;
              set({ [slot.name]: slot.optional && raw.trim() === '' ? null : raw });
            }} />
          {slot.variables && <VariablesMenu onPick={(name) => set({ [slot.name]: `${String(value ?? '')}{${name}}` })} />}
        </span>
      );
  }
}

/** Несколько меток (этап S4c, «создать задачу» с метками). */
function LabelsPicker({ value, onChange }: { value: number[]; onChange: (ids: number[]) => void }) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  if (refs.labels.length === 0) return <NoOptions text={t(`${K}.empty.labels`)} />;
  const toggle = (id: number) => onChange(value.includes(id)
    ? value.filter((item) => item !== id) : [...value, id]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={t(`${K}.slot.labels`)}
          className="h-7 max-w-[16rem] truncate px-2 text-sm font-normal">
          {value.length
            ? value.map((id) => refs.labels.find((item) => item.id === id)?.name ?? `#${id}`).join(', ')
            : t(`${K}.pick.labels`)}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2" align="start">
        {refs.labels.map((item) => (
          <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
            <Checkbox checked={value.includes(item.id)} onCheckedChange={() => toggle(item.id)} />
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: item.color }} />
            {item.name}
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function VariablesMenu({ onPick }: { onPick: (name: string) => void }) {
  const { t } = useTranslation();
  const { variables } = useAutomationRefs();
  if (variables.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-1.5"
          aria-label={t(`${K}.variables.insert`)} title={t(`${K}.variables.insert`)}>
          <Braces className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {variables.map((name) => (
          <DropdownMenuItem key={name} onSelect={() => onPick(name)}>
            <code className="mr-2 text-xs">{`{${name}}`}</code>{t(`${K}.variables.${name}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FieldValueEditor({ step, onChange, invalid }: { step: Step; onChange: (step: Step) => void; invalid?: Missing }) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const field = refs.fields.find((item) => item.id === step.field_id);
  const value = step.value;
  const set = (next: unknown) => onChange({ ...step, value: next });
  const label = t(`${K}.slot.fieldValue`);
  if (!field) return <NoOptions text={t(`${K}.pick.fieldFirst`)} />;
  if (field.type === 'list') {
    if (field.options.length === 0) return <NoOptions text={t(`${K}.empty.options`)} />;
    return (
      <Select value={value ? String(value) : undefined} onValueChange={set}>
        <SelectTrigger className={cn(TRIGGER, missingBorder(invalid))} aria-label={label}>
          <SelectValue placeholder={t(`${K}.pick.option`)} />
        </SelectTrigger>
        <SelectContent>
          {field.options.map((option) => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  }
  if (field.type === 'checkbox') {
    return (
      <Select value={value === false ? 'false' : 'true'} onValueChange={(raw) => set(raw === 'true')}>
        <SelectTrigger className={TRIGGER} aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="true">{t(`${K}.yes`)}</SelectItem>
          <SelectItem value="false">{t(`${K}.no`)}</SelectItem>
        </SelectContent>
      </Select>
    );
  }
  if (field.type === 'date') {
    return <DateInput aria-label={label} className={cn('h-7 w-36 text-sm', invalid === 'hint' && 'border-amber-500')}
      invalid={invalid === 'error'}
      value={typeof value === 'string' ? value : ''} onChange={(iso) => set(iso || null)} />;
  }
  return (
    <Input aria-label={label} inputMode={field.type === 'number' ? 'decimal' : undefined}
      className={cn('h-7 w-40 px-2 text-sm', missingBorder(invalid))}
      value={value === null || value === undefined ? '' : String(value)}
      onChange={(event) => set(event.target.value === '' ? null : event.target.value)} />
  );
}

function DueOffsetEditor({ step, onChange }: { step: Step; onChange: (step: Step) => void }) {
  const { t } = useTranslation();
  const offset = typeof step.offset_days === 'number' ? step.offset_days : 0;
  const when = offset < 0 ? 'before' : offset > 0 ? 'after' : 'on';
  const days = Math.abs(offset) || 1;
  const sign = (next: string, count: number) => (next === 'before' ? -count : next === 'after' ? count : 0);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {when !== 'on' && (
        <Input type="number" min={1} max={365} aria-label={t(`${K}.slot.number`)} className="h-7 w-20 px-2 text-sm"
          value={String(days)}
          onChange={(event) => onChange({ ...step, offset_days: sign(when, Math.max(1, Number(event.target.value) || 1)) })} />
      )}
      {when !== 'on' && (
        <Select value={step.working ? 'true' : 'false'} onValueChange={(raw) => onChange({ ...step, working: raw === 'true' })}>
          <SelectTrigger className={TRIGGER} aria-label={t(`${K}.slot.working`)}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="false">{t(`${K}.due.days`)}</SelectItem>
            <SelectItem value="true">{t(`${K}.due.workdays`)}</SelectItem>
          </SelectContent>
        </Select>
      )}
      <Select value={when} onValueChange={(next) => onChange({ ...step, offset_days: sign(next, days) })}>
        <SelectTrigger className={TRIGGER} aria-label={t(`${K}.slot.dueOffset`)}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="before">{t(`${K}.due.pick.before`)}</SelectItem>
          <SelectItem value="on">{t(`${K}.due.on`)}</SelectItem>
          <SelectItem value="after">{t(`${K}.due.pick.after`)}</SelectItem>
        </SelectContent>
      </Select>
    </span>
  );
}

function PeopleSearch({ onPick, exclude }: { onPick: (person: PersonOption) => void; exclude: number[] }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const search = useDebounced(query.trim());
  const { data: people = [], isFetching } = useQuery({
    queryKey: cardKeys.people(search),
    queryFn: () => peopleApi.search(search),
    enabled: search.length >= 2,
  });
  const candidates = people.filter((person) => !exclude.includes(person.id));
  return (
    <div className="space-y-2">
      <Input autoFocus value={query} placeholder={t('tasks.card.members.search', 'Найти сотрудника')}
        onChange={(event) => setQuery(event.target.value)} />
      <div className="max-h-56 overflow-y-auto">
        {search.length < 2 && <p className="px-1 py-2 text-xs text-muted-foreground">{t(`${K}.people.hint`)}</p>}
        {search.length >= 2 && !isFetching && candidates.length === 0 && (
          <p className="px-1 py-2 text-xs text-muted-foreground">
            {people.length === 0 ? t(`${K}.people.none`) : t(`${K}.people.allPicked`)}
          </p>
        )}
        {candidates.map((person) => (
          <button key={person.id} type="button" onClick={() => onPick(person)}
            className="flex w-full flex-col rounded px-2 py-1.5 text-left text-sm hover:bg-muted">
            <span>{person.full_name || person.email}</span>
            {person.email && <span className="text-xs text-muted-foreground">{person.email}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

function PersonPicker({ value, onChange, optionalText, invalid }: {
  value: number | null;
  onChange: (id: number | null) => void;
  optionalText: string | null;
  invalid?: Missing;
}) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={t(`${K}.slot.person`)}
          className={cn('h-7 px-2 text-sm font-normal', missingBorder(invalid))}>
          {value !== null ? personName(refs, value) : optionalText ?? t(`${K}.pick.person`)}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2" align="start">
        {optionalText && value !== null && (
          <Button type="button" variant="ghost" size="sm" className="mb-1 w-full justify-start"
            onClick={() => { onChange(null); setOpen(false); }}>
            {optionalText}
          </Button>
        )}
        <PeopleSearch exclude={value !== null ? [value] : []} onPick={(person) => {
          refs.rememberPerson(person.id, person.full_name || person.email);
          onChange(person.id);
          setOpen(false);
        }} />
      </PopoverContent>
    </Popover>
  );
}

function PeoplePicker({ value, onChange, invalid }: {
  value: number[];
  onChange: (ids: number[]) => void;
  invalid?: Missing;
}) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const [open, setOpen] = useState(false);
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1 rounded', value.length === 0 && missingRing(invalid))}>
      {value.map((id) => (
        <span key={id} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-sm">
          {personName(refs, id)}
          <button type="button" aria-label={t(`${K}.people.remove`, { name: personName(refs, id) })}
            onClick={() => onChange(value.filter((item) => item !== id))}>
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-sm font-normal">
            <Plus className="h-3.5 w-3.5" />{t(`${K}.people.add`)}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-2" align="start">
          <PeopleSearch exclude={value} onPick={(person) => {
            refs.rememberPerson(person.id, person.full_name || person.email);
            onChange([...value, person.id]);
          }} />
        </PopoverContent>
      </Popover>
    </span>
  );
}

