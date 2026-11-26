/**
 * navItems — ЕДИНЫЙ источник разделов приложения для авторизованного
 * пользователя.
 *
 * ЗАЧЕМ. Раньше десктопный `Header` и мобильный `BottomNav` вели свои списки
 * независимо, и они разошлись: из шапки были недостижимы мессенджер, почта и
 * файлы, а с телефона — договоры и согласования. Любая новая вкладка требовала
 * правки в двух местах, и одно из них регулярно забывали. Теперь список один,
 * а компоненты лишь по-разному его показывают: шапка — первые `primary` ссылок
 * в ряд и остальные в меню «Ещё», нижняя панель — свои иконки.
 *
 * Порядок в массиве значим: он же задаёт, что попадёт в видимую часть шапки, а
 * что уедет под «Ещё». Ставить новый раздел в начало — осознанное решение, а не
 * деталь оформления.
 */
import {
  Calculator,
  Calendar,
  CheckSquare,
  FileSignature,
  FileText,
  FolderOpen,
  Gavel,
  HardHat,
  Mail,
  MessageCircle,
  Newspaper,
  ShoppingCart,
  Stamp,
  Users,
  type LucideIcon,
} from 'lucide-react';

/** Какое право нужно, чтобы раздел был виден. */
export type NavRequirement =
  'always' | 'editor' | 'hr' | 'tasks' | 'department' | 'messenger' | 'mail' | 'bpp' | 'tender' | 'payroll'
  | 'contracts' | 'sites';

export interface NavItem {
  /** Стабильный ключ для React и тестов. */
  id: string;
  href: string;
  icon: LucideIcon;
  /** i18n-ключ и запасная подпись (в проекте всюду `t(key, fallback)`). */
  labelKey: string;
  labelFallback: string;
  requires: NavRequirement;
  /** Показывать в мобильной нижней панели. */
  inBottomNav?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'tasks', href: '/tasks', icon: CheckSquare, labelKey: 'profile.sidebar.tasks', labelFallback: 'Задачи', requires: 'tasks', inBottomNav: true },
  { id: 'calendar', href: '/calendar', icon: Calendar, labelKey: 'hr.nav.calendar', labelFallback: 'Календарь', requires: 'always', inBottomNav: true },
  { id: 'messenger', href: '/messenger', icon: MessageCircle, labelKey: 'nav.messenger', labelFallback: 'Чаты', requires: 'messenger', inBottomNav: true },
  { id: 'email', href: '/email', icon: Mail, labelKey: 'nav.email', labelFallback: 'Почта', requires: 'mail', inBottomNav: true },
  // Заморожен после переноса в БЗО (A6.2) — уходит в меню «Закупок и оплат»
  // как «Архив договоров» (`BppLayout`), см. `allowed`/`labelled`.
  { id: 'contracts', href: '/contracts', icon: FileSignature, labelKey: 'contracts.nav.title', labelFallback: 'Договоры', requires: 'contracts' },
  { id: 'signoff', href: '/signoff', icon: Stamp, labelKey: 'signoff.nav.title', labelFallback: 'Согласования', requires: 'always' },
  // Модуль БЗО: раздел со своим левым меню (`features/bpp/BppLayout`).
  { id: 'bpp', href: '/bpp', icon: ShoppingCart, labelKey: 'bpp.nav.title', labelFallback: 'Закупки и оплаты', requires: 'bpp' },
  // Тендерный модуль: раздел со своим левым меню (`features/tender/TenderLayout`).
  { id: 'tender', href: '/tender', icon: Gavel, labelKey: 'tender.nav.title', labelFallback: 'Тендеры', requires: 'tender' },
  // «Начисления» — экран бухгалтера (`apps.payroll`): кадровые документы с деньгами.
  { id: 'payroll', href: '/payroll', icon: Calculator, labelKey: 'payroll.nav.title', labelFallback: 'Начисления', requires: 'payroll' },
  { id: 'employees', href: '/hr/employees', icon: Users, labelKey: 'profile.sidebar.employees', labelFallback: 'Сотрудники', requires: 'hr', inBottomNav: true },
  // «Объекты» (25.11): где работают люди вне ЦО (`features/sites`), узел `hr.sites`.
  { id: 'sites', href: '/objects', icon: HardHat, labelKey: 'sites.nav.title', labelFallback: 'Объекты', requires: 'sites' },
  { id: 'files', href: '/files', icon: FolderOpen, labelKey: 'nav.files', labelFallback: 'Файлы', requires: 'department', inBottomNav: true },
  { id: 'news', href: '/news', icon: Newspaper, labelKey: 'header.news', labelFallback: 'Новости', requires: 'always' },
  { id: 'manage-news', href: '/manage/news', icon: FileText, labelKey: 'profile.sidebar.manageNews', labelFallback: 'Упр. Новостями', requires: 'editor' },
];

export interface NavAbilities {
  isEditor: boolean;
  isHr: boolean;
  hasTasks: boolean;
  hasDepartment: boolean;
  hasMessenger: boolean;
  hasMail: boolean;
  /** `bpp:read` — раздел «Закупки и оплаты» (гейт маршрута `/bpp/*` тот же). */
  hasBpp: boolean;
  /** `tender:read` — раздел «Тендеры» (гейт маршрута `/tender/*` тот же). */
  hasTender?: boolean;
  /** `payroll:read` — экран «Начисления» (гейт маршрута `/payroll` тот же). */
  hasPayroll?: boolean;
  /** `hr.sites: view` — модуль «Объекты» (25.11). */
  hasSites?: boolean;
  /**
   * Раздел «Договоры» заморожен после переноса в БЗО (A6.2). Тогда пункт
   * «Договоры» уходит из шапки в меню «Закупок и оплат» как «Архив
   * договоров»; без `bpp:read` туда не попасть — пункт остаётся в шапке под
   * именем «Архив договоров» (`labelled`), иначе архив стал бы недостижим.
   */
  contractsFrozen?: boolean;
}

const allowed = (item: NavItem, a: NavAbilities): boolean => {
  switch (item.requires) {
    case 'always': return true;
    case 'editor': return a.isEditor;
    case 'hr': return a.isHr;
    case 'tasks': return a.hasTasks;
    case 'department': return a.hasDepartment;
    case 'messenger': return a.hasMessenger;
    case 'mail': return a.hasMail;
    case 'bpp': return a.hasBpp;
    case 'tender': return Boolean(a.hasTender);
    case 'payroll': return Boolean(a.hasPayroll);
    case 'sites': return Boolean(a.hasSites);
    case 'contracts': return !(a.contractsFrozen && a.hasBpp);
    default: return false;
  }
};

/** Подпись пункта с учётом состояния раздела: архив «Договоров» (A6.2). */
const labelled = (item: NavItem, a: NavAbilities): NavItem =>
  item.id === 'contracts' && a.contractsFrozen
    ? { ...item, labelKey: 'contracts.nav.archive', labelFallback: 'Архив договоров' }
    : item;

/** Разделы, доступные пользователю, в каноническом порядке. */
export const visibleNavItems = (a: NavAbilities): NavItem[] =>
  NAV_ITEMS.filter((item) => allowed(item, a)).map((item) => labelled(item, a));

/** Разделы для мобильной нижней панели. */
export const bottomNavItems = (a: NavAbilities): NavItem[] =>
  visibleNavItems(a).filter((item) => item.inBottomNav);

/**
 * Делит список для шапки: первые `primaryCount` идут в ряд, остальные — в меню
 * «Ещё». Если «остаток» — ровно один пункт, меню ради него не заводим: одна
 * ссылка занимает меньше места, чем кнопка с выпадающим списком.
 */
export const splitForHeader = (
  items: NavItem[],
  primaryCount: number,
): { primary: NavItem[]; overflow: NavItem[] } => {
  if (items.length <= primaryCount + 1) return { primary: items, overflow: [] };
  return { primary: items.slice(0, primaryCount), overflow: items.slice(primaryCount) };
};
