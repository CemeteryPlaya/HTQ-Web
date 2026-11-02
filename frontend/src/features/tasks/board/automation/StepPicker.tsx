/**
 * Выбор шага автоматизации поиском (этап S5c, решение U-05): одна кнопка —
 * всплывающий список фраз по группам с полем «Найти…». Выбранная фраза сразу
 * встаёт в правило со значениями по умолчанию, пустые места подсвечиваются
 * там же; второй раз её настраивать не нужно.
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';

import { Button, type ButtonProps } from '@/components/ui/button';
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

import { newStep, phraseSpec, type PhraseSpec, type Role } from './phrases';
import { useAutomationRefs } from './refs';
import { stepText } from './render';
import type { Step } from './types';

const K = 'tasks.automation.picker';

interface Props {
  role: Role;
  /** Допустимые типы в порядке каталога. */
  types: string[];
  /** Группа типа — заголовок раздела списка. */
  groupOf: (type: string) => string;
  label: string;
  onPick: (step: Step) => void;
  variant?: ButtonProps['variant'];
  icon?: boolean;
  className?: string;
}

export function StepPicker({
  role, types, groupOf, label, onPick, variant = 'outline', icon = true, className,
}: Props) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const out = new Map<string, PhraseSpec[]>();
    for (const type of types) {
      const spec = phraseSpec(role, type);
      if (!spec) continue;
      const group = groupOf(type);
      out.set(group, [...(out.get(group) ?? []), spec]);
    }
    return [...out.entries()];
  }, [types, role, groupOf]);
  if (groups.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant={variant} size="sm" className={cn('gap-1', className)}>
          {icon && <Plus className="h-4 w-4" />}{label}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(34rem,calc(100vw-2rem))] p-0" align="start">
        <Command>
          <CommandInput placeholder={t(`${K}.search`)} />
          <CommandList className="max-h-80">
            <CommandEmpty>{t(`${K}.none`)}</CommandEmpty>
            {groups.map(([group, specs]) => {
              const heading = t(`tasks.automation.group.${role}.${group}`);
              return (
                <CommandGroup key={group} heading={heading}>
                  {specs.map((spec) => {
                    const text = stepText(t, refs, role, newStep(spec));
                    return (
                      <CommandItem key={spec.type} value={`${text} ${spec.type}`} keywords={[heading]}
                        onSelect={() => { onPick(newStep(spec)); setOpen(false); }}>
                        {text}
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
