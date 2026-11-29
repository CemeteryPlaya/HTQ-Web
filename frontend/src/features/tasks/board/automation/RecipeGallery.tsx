/**
 * Готовые сценарии раздела (этап S5c, решение U-04): карточки типовых
 * автоматизаций своего вида. Нажатие открывает конструктор уже заполненным.
 * Пока автоматизаций нет, галерея раскрыта; когда есть — свёрнута в одну
 * кнопку, чтобы не теснить список. Сценарий, который на доске уже есть (та же
 * фраза), помечен — второй такой же обычно не нужен.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/button';

import { AutomationIcon } from './icons';
import { RECIPES, recipeAbout, recipeName, type Recipe } from './recipes';
import { useAutomationRefs } from './refs';
import { sentence } from './render';
import type { Automation, AutomationKind } from './types';

const K = 'tasks.automation.recipes';

export function RecipeGallery({ kind, existing, expanded, onUse }: {
  kind: AutomationKind;
  /** Автоматизации этого вида на доске. */
  existing: Automation[];
  /** Раскрыта сразу (в разделе ещё нет автоматизаций). */
  expanded: boolean;
  onUse: (recipeId: string) => void;
}) {
  const { t } = useTranslation();
  const refs = useAutomationRefs();
  const [open, setOpen] = useState(expanded);
  const recipes = RECIPES.filter((recipe) => recipe.kind === kind);
  if (recipes.length === 0) return null;
  // Фразы считаются только у раскрытой галереи и по загруженным справочникам.
  const sentences = new Set(open && refs.ready ? existing.map((item) => sentence(t, refs, item)) : []);
  const present = (recipe: Recipe) => sentences.size > 0
    && sentences.has(sentence(t, refs, { kind, ...recipe.build(refs, t) }));
  return (
    <section aria-label={t(`${K}.title`)} className="mb-3 space-y-2">
      <Button type="button" variant="ghost" size="sm" className="-ml-2 gap-1.5 px-2"
        aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        <Sparkles className="h-4 w-4 text-amber-500" />
        {t(`${K}.title`)}
        <span className="text-xs text-muted-foreground">{recipes.length}</span>
      </Button>
      {open && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {recipes.map((recipe) => (
            <button key={recipe.id} type="button" onClick={() => onUse(recipe.id)}
              className="flex items-start gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary hover:bg-primary/5">
              <span className="shrink-0 rounded bg-muted p-1.5 text-muted-foreground">
                <AutomationIcon name={recipe.icon} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{recipeName(t, recipe)}</span>
                <span className="block text-xs text-muted-foreground">{recipeAbout(t, recipe)}</span>
                {present(recipe) && (
                  <span className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
                    <Check className="h-3.5 w-3.5" />{t(`${K}.present`)}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
