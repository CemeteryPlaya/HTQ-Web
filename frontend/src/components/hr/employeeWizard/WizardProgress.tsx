/**
 * Прогресс мастера создания сотрудника (волна 3, п.16; спека §2.5 п.3):
 * «Шаг N из M» (N — номер среди видимых шагов), процент и ряд кнопок-шагов.
 * Пройденные — с галочкой; кнопка шага активна, если шаг не дальше самого
 * дальнего достигнутого; текущий — `aria-current="step"`. На телефоне ряд
 * переносится, страница вбок не едет.
 */
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { CANONICAL_STEPS } from './steps';

interface Props {
  /** Видимые канонические шаги по порядку. */
  steps: readonly number[];
  /** Текущий канонический шаг. */
  current: number;
  /** Самый дальний достигнутый канонический шаг. */
  furthest: number;
  onGo: (step: number) => void;
  disabled?: boolean;
}

export function WizardProgress({ steps, current, furthest, onGo, disabled = false }: Props) {
  const { t } = useTranslation();
  const index = Math.max(0, steps.indexOf(current));
  const position = index + 1;
  const total = steps.length;
  const percent = Math.round((position / total) * 100);

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">
          {t('hr.pages.employees.wizard.progress', 'Шаг {{current}} из {{total}}', { current: position, total })}
        </span>
        <span className="text-muted-foreground">{percent} %</span>
      </div>
      <div
        role="progressbar"
        aria-label={t('hr.pages.employees.wizard.progressLabel', 'Ход заполнения')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <ol aria-label={t('hr.pages.employees.wizard.stepsLabel', 'Шаги мастера')} className="flex flex-wrap gap-1">
        {steps.map((step, i) => {
          const meta = CANONICAL_STEPS.find((s) => s.step === step)!;
          const isCurrent = step === current;
          const passed = i < index;
          return (
            <li key={step}>
              <button
                type="button"
                aria-current={isCurrent ? 'step' : undefined}
                disabled={disabled || step > furthest}
                onClick={() => onGo(step)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  isCurrent ? 'border-primary bg-primary/10 font-medium text-foreground' : 'hover:bg-muted',
                )}
              >
                <span className={cn(
                  'inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px]',
                  passed ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                )}>
                  {passed ? <Check className="h-3 w-3" aria-hidden /> : i + 1}
                </span>
                {t(meta.titleKey, meta.fallback)}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default WizardProgress;
