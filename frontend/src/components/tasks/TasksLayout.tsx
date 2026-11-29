import React, { useState, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Header } from '@/components/Header';
import { BackToProfile } from '@/components/BackToProfile';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';
import { Input } from '@/components/ui/input';
import { SectionNav, SectionRibbon } from '@/components/layout/SectionNav';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import {
  BarChart3,
  CheckSquare,
  ClipboardList,
  Map,
  CalendarRange,
  HardHat,
  Layers,
  MapPin,
  Truck,
  Search,
  Users,
  X,
  ChevronDown,
  type LucideIcon,
} from 'lucide-react';

type TaskNavItem = {
  to: string;
  icon: LucideIcon;
  labelKey: string;
  elevatedOnly: boolean;
  category: 'ops' | 'planning' | 'resources' | 'analytics';
};

const taskNavItems: TaskNavItem[] = [
  // ── Оперативные работы
  { to: '/tasks', icon: CheckSquare, labelKey: 'tasks.nav.tasks', elevatedOnly: false, category: 'ops' },
  { to: '/tasks/daily', icon: ClipboardList, labelKey: 'tasks.nav.daily', elevatedOnly: false, category: 'ops' },
  { to: '/tasks/project-daily', icon: Users, labelKey: 'tasks.nav.projectDaily', elevatedOnly: true, category: 'ops' },

  // ── Планирование
  { to: '/tasks/roadmap', icon: Map, labelKey: 'tasks.nav.roadmap', elevatedOnly: true, category: 'planning' },
  { to: '/manage/projects', icon: Layers, labelKey: 'tasks.nav.projects', elevatedOnly: true, category: 'planning' },

  // ── Ресурсы и объекты
  { to: '/tasks/resources', icon: CalendarRange, labelKey: 'tasks.nav.resources', elevatedOnly: true, category: 'resources' },
  { to: '/tasks/equipment', icon: Truck, labelKey: 'tasks.nav.equipment', elevatedOnly: true, category: 'resources' },
  { to: '/tasks/sites', icon: MapPin, labelKey: 'tasks.nav.sites', elevatedOnly: true, category: 'resources' },
  { to: '/tasks/contractors', icon: HardHat, labelKey: 'tasks.nav.contractors', elevatedOnly: true, category: 'resources' },

  // ── Аналитика
  { to: '/tasks/reports', icon: BarChart3, labelKey: 'tasks.nav.reports', elevatedOnly: true, category: 'analytics' },
];

/** С какого числа пунктов меню слева нужны поиск и заголовки групп: в двух-трёх
 * пунктах искать незачем, а заголовок единственной группы ничего не делит. */
export const SIDEBAR_FULL_FROM = 6;

const categoryTitleKeys: Record<string, string> = {
  ops: 'tasks.nav.categories.ops',
  planning: 'tasks.nav.categories.planning',
  resources: 'tasks.nav.categories.resources',
  analytics: 'tasks.nav.categories.analytics',
};

interface Props {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  /** Доска (этап S6a): вся ширина и высота окна, компактная шапка раздела,
   * то же меню разделов слева; колонки доски прокручиваются вбок. */
  wide?: boolean;
}

/** Пункт «Задачи» — это и доски, и их таблица (этап S6a). */
function isActive(to: string, pathname: string): boolean {
  if (to === '/tasks') {
    return pathname === '/tasks' || pathname === '/tasks/list'
      || pathname === '/tasks/board' || pathname.startsWith('/tasks/board/');
  }
  return pathname === to;
}

export const TasksLayout: React.FC<Props> = ({ title, subtitle, children, wide = false }) => {
  const { t } = useTranslation();
  const location = useLocation();
  const { activeProfile } = useActiveProfile();
  const permissions = usePermissions();
  const elevated = permissions.atLeast('tasks', 'admin');
  const [searchQuery, setSearchQuery] = useState('');

  const visibleNavItems = useMemo(() => {
    return taskNavItems.filter((item) => elevated || !item.elevatedOnly);
  }, [elevated]);

  const fullSidebar = visibleNavItems.length >= SIDEBAR_FULL_FROM;

  const filteredNavItems = useMemo(() => {
    if (!fullSidebar || !searchQuery.trim()) return visibleNavItems;
    const q = searchQuery.toLowerCase();
    return visibleNavItems.filter((item) => {
      const label = t(item.labelKey).toLowerCase();
      return label.includes(q);
    });
  }, [visibleNavItems, fullSidebar, searchQuery, t]);

  const groupedNav = useMemo(() => {
    const groups: Record<string, TaskNavItem[]> = {
      ops: [],
      planning: [],
      resources: [],
      analytics: [],
    };
    filteredNavItems.forEach((item) => {
      if (groups[item.category]) {
        groups[item.category].push(item);
      }
    });
    return groups;
  }, [filteredNavItems]);

  const navItem = (item: TaskNavItem) => ({
    to: item.to,
    icon: item.icon,
    label: t(item.labelKey),
    active: isActive(item.to, location.pathname),
  });

  const mobileNav = <SectionRibbon items={visibleNavItems.map(navItem)} />;

  const sidebar = (
    <SectionNav
      header={fullSidebar ? (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('tasks.nav.searchSections')}
            className="pl-8 pr-8 h-8 text-xs rounded-lg bg-control/60 border-transparent focus:bg-background"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
              aria-label={t('common.clear', 'Очистить')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ) : undefined}
      groups={Object.entries(groupedNav).map(([catKey, items]) => ({
        key: catKey,
        title: fullSidebar ? t(categoryTitleKeys[catKey]) : undefined,
        items: items.map(navItem),
      }))}
      footer={filteredNavItems.length === 0 ? (
        <div className="py-4 text-center text-xs text-muted-foreground">
          {t('tasks.nav.noSections')}
        </div>
      ) : undefined}
    />
  );

  if (wide) {
    // Доска — главное на экране (аудит 29.11.2026, rl-01): бокового меню нет,
    // разделы — переключателем у заголовка. Больше четырёх разделов (у
    // администратора задач) — «Оперативные» на виду, остальные в «Ещё».
    const segmentItems = visibleNavItems.length <= 4
      ? visibleNavItems
      : visibleNavItems.filter((item) => item.category === 'ops');
    const moreItems = visibleNavItems.filter((item) => !segmentItems.includes(item));
    const moreActive = moreItems.some((item) => isActive(item.to, location.pathname));
    const segmentClass = (active: boolean) => cn(
      'inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium transition-colors',
      active
        ? 'bg-card text-foreground shadow-[0_1px_2px_hsl(220_25%_20%/0.12)]'
        : 'text-muted-foreground hover:text-foreground',
    );

    return (
      <div className="flex h-[100dvh] flex-col bg-page">
        <Header />
        <main className="flex min-h-0 flex-1 flex-col pb-16 md:pb-0">
          <div className="flex min-h-0 w-full flex-1 flex-col gap-3 px-4 pb-4 pt-3 sm:px-6">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <BackToProfile className="mb-0 text-xs" />
              <h1 className="font-display text-xl font-bold tracking-tight text-foreground">{title}</h1>
              <nav
                aria-label={t('tasks.nav.sections', 'Разделы задач')}
                className="hidden items-center gap-0.5 rounded-[10px] bg-control p-0.5 lg:inline-flex"
              >
                {segmentItems.map((item) => {
                  const active = isActive(item.to, location.pathname);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      className={segmentClass(active)}
                    >
                      {t(item.labelKey)}
                    </Link>
                  );
                })}
                {moreItems.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger className={cn(segmentClass(moreActive), 'outline-none')}>
                      {t('header.more', 'Ещё')}
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-56">
                      {moreItems.map((item) => (
                        <DropdownMenuItem key={item.to} asChild>
                          <Link to={item.to} className="flex items-center gap-2">
                            <item.icon className="h-4 w-4" aria-hidden />
                            {t(item.labelKey)}
                          </Link>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </nav>
              {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
            </div>
            {mobileNav}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-page flex flex-col">
      <Header />
      <main className="flex-1">
        <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          {/* Header & Back link */}
          <div className="mb-6 flex flex-col gap-3">
            <BackToProfile className="mb-0 text-xs" />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="page-title">
                  {title}
                </h1>
                {subtitle && (
                  <p className="page-subtitle">{subtitle}</p>
                )}
              </div>
            </div>
          </div>

          {/* Mobile horizontal scroll nav */}
          {mobileNav}

          {/* Main Layout Grid */}
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[280px_minmax(0,1fr)] items-start">
            {/* Desktop Sticky Sidebar */}
            <aside className="hidden lg:block sticky top-24 z-20">
              {sidebar}
            </aside>

            {/* Content Area */}
            <div className="space-y-6 min-w-0 w-full">
              {children}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

export default TasksLayout;
