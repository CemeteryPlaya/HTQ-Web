import React from 'react';
import { Link } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import {
  sectionNavGroupTitleClass,
  sectionNavItemClass,
  sectionRibbonClass,
  sectionRibbonItemClass,
} from './sectionNavStyles';

export interface SectionNavItem {
  to: string;
  icon: LucideIcon;
  label: string;
  active: boolean;
}

export interface SectionNavGroup {
  key: string;
  /** Подпись группы; без неё пункты идут без заголовка. */
  title?: string;
  items: SectionNavItem[];
}

interface Props {
  groups: SectionNavGroup[];
  /** Над пунктами — например, поиск по разделам. */
  header?: React.ReactNode;
  /** Под пунктами — например, «ничего не найдено». */
  footer?: React.ReactNode;
  className?: string;
}

/** Боковое меню раздела на компьютере (см. sectionNavStyles.ts). */
export const SectionNav: React.FC<Props> = ({ groups, header, footer, className }) => (
  <div className={cn('space-y-4', className)}>
    {header}
    <nav className="space-y-4">
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <div key={group.key}>
            {group.title && <div className={sectionNavGroupTitleClass}>{group.title}</div>}
            <div className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={item.active ? 'page' : undefined}
                  className={sectionNavItemClass(item.active)}
                >
                  <item.icon className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                </Link>
              ))}
            </div>
          </div>
        ),
      )}
    </nav>
    {footer}
  </div>
);

/** То же меню на телефоне — прокручиваемой лентой. */
export const SectionRibbon: React.FC<{ items: SectionNavItem[]; className?: string }> = ({ items, className }) => (
  <nav className={cn(sectionRibbonClass, className)}>
    {items.map((item) => (
      <Link
        key={item.to}
        to={item.to}
        aria-current={item.active ? 'page' : undefined}
        className={sectionRibbonItemClass(item.active)}
      >
        <item.icon className="h-4 w-4 shrink-0" aria-hidden />
        {item.label}
      </Link>
    ))}
  </nav>
);
