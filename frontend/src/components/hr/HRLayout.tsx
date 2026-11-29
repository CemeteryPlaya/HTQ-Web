import React, { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Header } from '@/components/Header';
import { BackToProfile } from '@/components/BackToProfile';
import { usePermissions } from '@/hooks/usePermissions';
import { hrNavVisible } from '@/app/navigation/hrNavAccess';
import { HRQuickActionsBar } from './HRQuickActionsBar';
import { SectionNav, SectionRibbon } from '@/components/layout/SectionNav';
import { translatedMap } from '@/lib/i18n/translatedMap';
import {
  Users,
  Building2,
  Briefcase,
  FileText,
  Clock,
  ClipboardList,
  History,
  Handshake,
  Archive,
  Link2,
  Network,
  IdCard,
  CalendarDays,
  Wallet,
  FileCheck2,
  FolderOpen,
  Stamp,
  type LucideIcon,
} from 'lucide-react';

/* Кому виден пункт — решает `hrNavVisible` по маршруту (`app/navigation/
 * hrNavAccess.ts`): правило одно на `HRLayout` и `ProfileSidebar`, и оно
 * читает права из `usePermissions`, а не кадровый уровень (задача 10 блока
 * I). Поэтому у пункта нет поля `levels`: список уровней здесь был второй,
 * параллельной моделью прав. */
type HRNavItem = {
  to: string;
  icon: LucideIcon;
  labelKey: string;
  category: 'people' | 'org' | 'tracking' | 'admin';
  /** Ещё адреса (префиксы), на которых пункт подсвечен: один пункт «Кадровые
   *  документы» ведёт на семь вкладок и их карточки. */
  also?: string[];
};

/** Кадровые документы (личное дело, этап 4) — вкладки одного экрана и
 *  журнал регистрации (вход — кнопкой с экрана документов). */
const HR_DOC_PATHS = [
  '/hr/orders', '/hr/bonuses', '/hr/awards', '/hr/reprimands',
  '/hr/leave-requests', '/hr/business-trips', '/hr/vacation-schedules',
  '/hr/registration-journal',
];

const isActive = (item: HRNavItem, pathname: string) =>
  pathname === item.to || Boolean(item.also?.some((prefix) => pathname.startsWith(prefix)));

const navItems: HRNavItem[] = [
  // ── Персонал
  { to: '/hr/employees', icon: Users, labelKey: 'hr.nav.employees', category: 'people' },
  { to: '/hr/personnel-files', icon: FolderOpen, labelKey: 'hr.nav.personnelFiles', category: 'people' },
  { to: '/hr/esutd', icon: FileCheck2, labelKey: 'hr.nav.esutd', category: 'people' },
  { to: '/hr/orders', icon: Stamp, labelKey: 'hr.nav.hrDocs', category: 'people', also: HR_DOC_PATHS },
  { to: '/hr/accounts', icon: IdCard, labelKey: 'hr.nav.accounts', category: 'people' },
  { to: '/hr/identity-requests', icon: IdCard, labelKey: 'hr.nav.identityRequests', category: 'people' },
  { to: '/hr/recruitment', icon: ClipboardList, labelKey: 'hr.nav.recruitment', category: 'people' },
  { to: '/hr/archive', icon: Archive, labelKey: 'hr.nav.archive', category: 'people' },

  // ── Организация
  { to: '/hr/departments', icon: Building2, labelKey: 'hr.nav.structure', category: 'org' },
  { to: '/hr/positions', icon: Briefcase, labelKey: 'hr.nav.positions', category: 'org' },
  { to: '/hr/org-chart', icon: Network, labelKey: 'hr.nav.orgChart', category: 'org' },
  { to: '/hr/pmo', icon: Handshake, labelKey: 'hr.nav.pmo', category: 'org' },

  // ── Учёт и Время
  { to: '/hr/time-tracking', icon: Clock, labelKey: 'hr.nav.timeTracking', category: 'tracking' },
  { to: '/hr/production-calendar', icon: CalendarDays, labelKey: 'hr.nav.productionCalendar', category: 'tracking' },
  { to: '/hr/staffing', icon: Wallet, labelKey: 'hr.nav.staffing', category: 'tracking' },
  { to: '/hr/documents', icon: FileText, labelKey: 'hr.nav.documents', category: 'tracking' },

  // ── История и Сервис
  { to: '/hr/share-links', icon: Link2, labelKey: 'hr.nav.shareLinks', category: 'admin' },
  { to: '/hr/history', icon: History, labelKey: 'hr.nav.history', category: 'admin' },
];

/* Карта уровня модуля: `t` из хука здесь недоступен, а подставить перевод в
 * значения нельзя — на импорте словарь i18n ещё не загружен, и подпись застыла
 * бы языком на момент сборки. Поэтому ключи переводятся на чтение — тем же
 * `translatedMap`, что и остальные такие таблицы в HR. Без него значение
 * уходило в разметку как есть, и в шапке группы читалось «HR.NAV.GROUPS.PEOPLE»
 * (капс — от `uppercase` на самом заголовке). */
const categoryTitles: Record<string, string> = translatedMap({
  people: 'hr.nav.groups.people',
  org: 'hr.nav.groups.org',
  tracking: 'hr.nav.groups.tracking',
  admin: 'hr.nav.groups.admin',
});

interface Props {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}

export const HRLayout: React.FC<Props> = ({ title, subtitle, children }) => {
  const { t } = useTranslation();
  const location = useLocation();
  const permissions = usePermissions();

  const visibleNavItems = useMemo(
    () => navItems.filter((item) => hrNavVisible(permissions, item.to)),
    [permissions],
  );

  const groupedNav = useMemo(() => {
    const groups: Record<string, HRNavItem[]> = {
      people: [],
      org: [],
      tracking: [],
      admin: [],
    };
    visibleNavItems.forEach((item) => {
      if (groups[item.category]) {
        groups[item.category].push(item);
      }
    });
    return groups;
  }, [visibleNavItems]);

  const navItem = (item: HRNavItem) => ({
    to: item.to,
    icon: item.icon,
    label: t(item.labelKey),
    active: isActive(item, location.pathname),
  });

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
                <h1 className="page-title">{title}</h1>
                {subtitle && <p className="page-subtitle">{subtitle}</p>}
              </div>
            </div>
          </div>

          {/* Меню раздела — общий вид (components/layout/SectionNav). */}
          <SectionRibbon items={visibleNavItems.map(navItem)} />

          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="hidden lg:block">
              <SectionNav
                className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto scrollbar-thin"
                groups={Object.entries(groupedNav).map(([catKey, items]) => ({
                  key: catKey,
                  // Через t(): categoryTitles хранит КЛЮЧИ перевода, как и
                  // labelKey у пунктов. Без вызова сюда попадала сама строка
                  // ключа — «hr.nav.groups.people» вместо «Персонал».
                  title: t(categoryTitles[catKey] ?? catKey),
                  items: items.map(navItem),
                }))}
              />
            </aside>

            {/* Main HR Page Content */}
            <div className="min-w-0 space-y-6">
              <HRQuickActionsBar />
              {children}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

export default HRLayout;
