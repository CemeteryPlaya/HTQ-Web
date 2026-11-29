/**
 * Вид меню раздела — один на «Задачи», «Кадры», «Запросы» и профиль (аудит вида
 * 29.11.2026, st-05 и mb-03). Раньше у каждого раздела было своё: сплошная
 * зелёная плашка, полоса слева, карточка с рамкой вокруг. Теперь меню без
 * карточки, подписи групп обычным регистром, выбранный пункт — мягкая
 * заливка без полосы и стрелки. Компоненты — SectionNav.tsx.
 */
import { cn } from '@/lib/utils';

/** Пункт бокового меню (компьютер). */
export function sectionNavItemClass(active: boolean): string {
  return cn(
    'group flex min-h-[36px] items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors duration-150',
    active
      ? 'bg-primary/10 text-primary font-semibold'
      : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
  );
}

/** Подпись группы пунктов. */
export const sectionNavGroupTitleClass = 'px-3 pb-1 text-xs font-semibold text-muted-foreground';

/** Пункт ленты меню на телефоне. */
export function sectionRibbonItemClass(active: boolean): string {
  return cn(
    'flex min-h-[40px] shrink-0 items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-medium whitespace-nowrap transition-colors',
    active
      ? 'bg-primary/10 text-primary font-semibold'
      : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
  );
}

/** Лента меню на телефоне: без рамки, мягкий край справа подсказывает, что
 *  дальше есть ещё. */
export const sectionRibbonClass =
  'mb-5 -mx-4 flex items-center gap-1 overflow-x-auto px-4 pb-1 scrollbar-none [mask-image:linear-gradient(90deg,#000_88%,transparent)] lg:hidden';
