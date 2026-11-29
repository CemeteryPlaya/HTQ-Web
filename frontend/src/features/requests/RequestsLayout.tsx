/** Layout wrapper for all /requests pages — mirrors TasksLayout (Header,
 *  back-to-profile link, page title, side nav). */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

import { Header } from '@/components/Header';
import { BackToProfile } from '@/components/BackToProfile';
import { SectionNav, SectionRibbon } from '@/components/layout/SectionNav';
import {
  BarChart3, Database, FolderKanban, Layers, LineChart, Table2, Inbox as InboxIcon,
} from 'lucide-react';

import { usePermissions } from '@/hooks/usePermissions';


const requestsNavItems = [
  { to: '/requests',           icon: InboxIcon,    labelKey: 'requests.nav.inbox',     adminOnly: false },
  { to: '/requests/my-stats',  icon: LineChart,    labelKey: 'requests.nav.myStats',   adminOnly: false },
  { to: '/requests/templates', icon: Layers,       labelKey: 'requests.nav.templates', adminOnly: true },
  { to: '/requests/reference', icon: Database,     labelKey: 'requests.nav.reference', adminOnly: true },
  { to: '/requests/data',      icon: Table2,       labelKey: 'requests.nav.data',      adminOnly: false },
  { to: '/requests/projects',  icon: FolderKanban, labelKey: 'requests.nav.projects',  adminOnly: true },
  { to: '/requests/stats',     icon: BarChart3,    labelKey: 'requests.nav.stats',     adminOnly: true },
];

interface Props {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

export const RequestsLayout: React.FC<Props> = ({ title, subtitle, actions, children }) => {
  const { t } = useTranslation();
  const location = useLocation();
  const permissions = usePermissions();
  const isAdmin = permissions.atLeast('approvals', 'admin');
  const visibleNavItems = requestsNavItems.filter((item) => !item.adminOnly || isAdmin);
  const navItems = visibleNavItems.map((item) => ({
    to: item.to,
    icon: item.icon,
    label: t(item.labelKey),
    active: item.to === '/requests'
      ? location.pathname === '/requests'
      : location.pathname.startsWith(item.to),
  }));

  return (
    <div className="min-h-screen bg-page flex flex-col">
      <Header />
      <main className="flex-1">
        <div className="container mx-auto px-4 py-8">
          <div className="mb-6 flex flex-col gap-4">
            <BackToProfile className="mb-0" />

            <div className="flex flex-wrap items-end justify-between gap-4">
              {/* Надписи раздела над заголовком нет: раздел виден по меню слева. */}
              <div>
                <h1 className="page-title">{title}</h1>
                {subtitle && <p className="page-subtitle">{subtitle}</p>}
              </div>
              {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
            </div>
          </div>

          {/* Меню раздела — общий вид (components/layout/SectionNav). */}
          <SectionRibbon items={navItems} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[240px_minmax(0,1fr)] items-start">
            <aside className="hidden lg:block">
              <SectionNav groups={[{ key: 'requests', items: navItems }]} />
            </aside>

            <div className="space-y-6 min-w-0 w-full">
              {children}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

export default RequestsLayout;
