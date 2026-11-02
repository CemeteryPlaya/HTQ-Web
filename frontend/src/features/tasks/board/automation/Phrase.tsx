/**
 * Фраза шага автоматизации: текстом (`mode="text"`) или с полями выбора на
 * местах параметров (`mode="edit"`), как в конструкторе Butler Trello.
 */
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { missingSlots, phraseSpec, type Role } from './phrases';
import { useAutomationRefs } from './refs';
import { SlotEditor } from './SlotEditor';
import { prefixText, stepText, tokens } from './render';
import type { Step } from './types';

interface Props {
  role: Role;
  step: Step;
  mode?: 'text' | 'edit';
  onChange?: (step: Step) => void;
  /** Подсветить незаполненные места: `hint` — сразу (шаг встал со
   * значениями по умолчанию, осталось дописать), `error` — после попытки
   * сохранить. */
  highlight?: 'hint' | 'error';
  className?: string;
}

export function Phrase({ role, step, mode = 'text', onChange, highlight, className }: Props) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const spec = phraseSpec(role, step.type);
  if (!spec) return <span className={className}>{step.type}</span>;
  if (mode === 'text' || !onChange) {
    return <span className={className}>{stepText(t, refs, role, step)}</span>;
  }
  const missing = new Set(highlight ? missingSlots(spec, step).map((slot) => slot.name) : []);
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 leading-7', className)}>
      {tokens(t, spec, step).map((token, index) => (
        <Fragment key={index}>
          {'text' in token
            ? token.text.trim() && <span>{token.text.trim()}</span>
            : (
              <>
                {token.slot.prefix && (
                  <span className="text-muted-foreground">{prefixText(t, token.slot, true)}</span>
                )}
                <SlotEditor spec={spec} slot={token.slot} step={step} onChange={onChange}
                  invalid={missing.has(token.slot.name) ? highlight : false} />
              </>
            )}
        </Fragment>
      ))}
    </span>
  );
}
