import React, { useState, useEffect, Suspense } from 'react';
import { Menu, X, Search, ArrowLeft, UserCircle, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';
import { useContractsFreeze } from '@/hooks/useContractsFreeze';
import { splitForHeader, visibleNavItems, type NavItem } from '@/app/navigation/navItems';
import { requestDesktopPermission } from '@/lib/notifications/desktop';
import {
  closeCreateTask, getCreateTaskSnapshot, openCreateTask, useCreateTaskDialog,
} from '@/lib/tasks/createTaskDialog';
import { CompanySwitcher } from '@/components/companies/CompanySwitcher';
import { ArchivedCompanyBanner } from '@/components/companies/ArchivedCompanyBanner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
const logo = '/images/logo.webp';

// Lazy-load heavy components only needed by logged-in users
const NotificationsViewer = React.lazy(() =>
  import('./NotificationsViewer').then(m => ({ default: m.NotificationsViewer }))
);
const LanguageSwitcher = React.lazy(() =>
  import('./LanguageSwitcher').then(m => ({ default: m.LanguageSwitcher }))
);
const CreateTaskModal = React.lazy(() =>
  import('./tasks/CreateTaskModal').then(m => ({ default: m.CreateTaskModal }))
);
const GlobalSearch = React.lazy(() =>
  import('./GlobalSearch').then(m => ({ default: m.GlobalSearch }))
);
// Непрочитанные чаты: уведомления рабочего стола и число у пункта «Чаты».
// Лениво, как соседи: модуль открывает сокет, нужный только вошедшему.
const MessengerNotifier = React.lazy(() =>
  import('@/features/messenger/MessengerBadge').then(m => ({ default: m.MessengerNotifier }))
);
const MessengerBadge = React.lazy(() =>
  import('@/features/messenger/MessengerBadge').then(m => ({ default: m.MessengerBadge }))
);

export const Header = () => {
  const { t } = useTranslation();
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  // Окно создания задачи — общее с кнопкой «+ Общая задача» доски (ревью
  // 30.11, п.11): состояние в хранилище `lib/tasks/createTaskDialog`.
  const { open: isCreateOpen, defaults: createDefaults } = useCreateTaskDialog();
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [showDeferredControls, setShowDeferredControls] = useState(false);
  const navigate = useNavigate();
  // Именно роутерный `useLocation`, а не глобальный `window.location`: последний
  // не перерисовывает Header при SPA-переходе, и `isSubpage` залипал бы на том
  // значении, что было на момент полной загрузки страницы.
  const location = useLocation();
  const isSubpage = location.pathname !== '/';

  // Окно не переживает уход со страницы: размонтирование шапки и смена
  // pathname закрывают его (смена только `?card=`/фильтров — нет). Вызов при
  // монтировании безвреден: закрытое окно `closeCreateTask` не трогает.
  useEffect(() => () => closeCreateTask(), []);
  useEffect(() => {
    closeCreateTask();
  }, [location.pathname]);

  const { activeProfile, isLoggedIn } = useActiveProfile({
    staleTime: 5 * 60 * 1000,
  });
  const permissions = usePermissions();
  // «Договоры» после переноса в БЗО — архив в меню «Закупок и оплат» (A6.2).
  const { frozen: contractsFrozen } = useContractsFreeze();

  useEffect(() => {
    const handleScroll = () => {
      const offset = window.scrollY;
      if (offset > 50) {
        setIsScrolled(true);
      } else if (offset < 30) {
        setIsScrolled(false);
      }
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    if (isMobileMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMobileMenuOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isLoggedIn) return; // Search & create are for logged-in users only.

      // Create task hotkey: Cmd+K or Ctrl+K. В поле ввода — ничего; открытое
      // окно не закрывается (закрывают Esc и «Отмена»). Состояние — на момент
      // нажатия, геттером: значение из замыкания эффекта устарело бы.
      // Браузерное действие сочетания (Chrome/Edge уводят фокус в адресную
      // строку) гасится всегда, как и до общего окна: и в поле, и при
      // открытом окне «ничего» значит ничего, а не переход в адресную строку.
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        const el = document.activeElement as HTMLElement | null;
        const tag = el?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
        if (!getCreateTaskSnapshot().open) openCreateTask();
        return;
      }

      // Global search hotkey: "/" — but never while typing in a field.
      if (e.key === '/' && !(e.metaKey || e.ctrlKey || e.altKey)) {
        const el = document.activeElement as HTMLElement | null;
        const tag = el?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable) return;
        e.preventDefault();
        setIsSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isLoggedIn]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setShowDeferredControls(true);
    }, 1200);

    return () => window.clearTimeout(timeoutId);
  }, []);

  const publicLinks = [
    { label: t('header.about'), href: '/#about', isInternal: true },
    { label: t('header.projects'), href: '/projects', isInternal: false },
    { label: t('header.services'), href: '/services', isInternal: false },
    { label: t('header.news'), href: '/news', isInternal: false },
  ];

  // Разделы для залогиненного берём из единого списка (app/navigation/navItems),
  // общего с мобильной нижней панелью — раньше два списка жили порознь и
  // разошлись: из шапки были недостижимы чаты, почта и файлы.
  const employeeNav = visibleNavItems({
    isEditor: permissions.atLeast('cms', 'write'),
    isHr: permissions.atLeast('hr', 'read'),
    hasTasks: permissions.atLeast('tasks', 'read'),
    hasDepartment: Boolean(activeProfile?.department),
    hasMessenger: permissions.atLeast('messenger', 'read'),
    hasMail: permissions.atLeast('mail', 'read'),
    hasBpp: permissions.atLeast('bpp', 'read'),
    hasTender: permissions.atLeast('tender', 'read'),
    hasPayroll: permissions.atLeast('payroll', 'read'),
    contractsFrozen,
  });

  // Вкладок стало больше, чем помещается в один ряд: держим в ряду первые
  // четыре, остальное — под «Ещё». Ряд делит место с логотипом, поиском,
  // уведомлениями, языком и кнопкой профиля, поэтому порог низкий намеренно.
  const { primary, overflow } = splitForHeader(employeeNav, 4);

  const navLinkClass = 'link-underline font-medium transition-colors duration-300 text-foreground hover:text-primary whitespace-nowrap';

  // У пункта «Чаты» — число непрочитанных; клик по нему — жест, по которому
  // браузер разрешает спросить про уведомления рабочего стола.
  const isMessenger = (item: NavItem) => item.id === 'messenger';
  const navItemExtras = (item: NavItem) => (
    isMessenger(item) && showDeferredControls
      ? <Suspense fallback={null}><MessengerBadge /></Suspense>
      : null
  );
  const navItemClick = (item: NavItem) => (
    isMessenger(item) ? () => requestDesktopPermission() : undefined
  );

  const renderEmployeeLink = (item: NavItem) => (
    <Link key={item.id} to={item.href} className={navLinkClass} onClick={navItemClick(item)}>
      {t(item.labelKey, item.labelFallback)}
      {navItemExtras(item)}
    </Link>
  );

  const mobileLinkClass = 'text-foreground font-medium min-h-[44px] px-4 py-3 rounded-xl hover:bg-accent/60 hover:text-primary transition-colors flex items-center w-full text-base';

  return (
    <header
      className={`sticky top-0 z-50 transition-all duration-500 ${isScrolled
        ? 'py-3 bg-white/85 shadow-sm border-b border-white/40 opacity-95'
        : 'py-5 bg-white/70 shadow-sm border-b border-white/30 opacity-90'
        }`}
    >
      <div className="container-custom flex items-center justify-between">
        {/* Logo & Mobile Back button */}
        <div className="flex items-center gap-2 shrink-0">
          {isSubpage && (
            <button
              type="button"
              onClick={() => {
                if (window.history.length > 1) {
                  navigate(-1);
                } else {
                  navigate('/myprofile');
                }
              }}
              className="md:hidden inline-flex items-center gap-1.5 min-h-[44px] min-w-[44px] px-3.5 py-2.5 rounded-full bg-muted/70 text-xs font-semibold text-foreground hover:bg-muted active:scale-95 transition-all border shadow-2xs calm:gap-1 calm:border-transparent calm:bg-transparent calm:px-1 calm:text-[15px] calm:font-medium calm:text-primary calm:shadow-none calm:hover:bg-transparent"
              aria-label={t('common.back', 'Назад')}
            >
              <ArrowLeft className="h-4 w-4 text-primary shrink-0" />
              <span>{t('common.back', 'Назад')}</span>
            </button>
          )}
          <a href="/" className="flex min-h-[44px] min-w-[44px] items-center gap-3 group">
            <img
              src={logo}
              alt="Hi-Tech Group Logo"
              width={120}
              height={40}
              className="h-9 sm:h-10 w-auto transition-transform duration-300 group-hover:scale-110"
            />
            <div className={`flex flex-col justify-center h-10 transition-colors duration-300 text-foreground ${isSubpage ? 'hidden sm:flex' : 'flex'}`}>
              <span className="font-display font-bold text-lg leading-tight">Hi-Tech Group</span>
              {/* Слоган — только для гостя сайта: в рабочей шапке его место
                  нужно меню. */}
              {!isLoggedIn && (
                <span className="text-[10px] align-center leading-tight opacity-80 max-w-[140px]">
                  Construction services in energy sector
                </span>
              )}
            </div>
          </a>
        </div>

        {/* Desktop Navigation */}
        <nav className="hidden md:flex items-center gap-4 lg:gap-6 min-w-0">
          {isLoggedIn ? (
            <>
              {primary.map(renderEmployeeLink)}
              {overflow.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    className={`${navLinkClass} inline-flex items-center gap-1 outline-none`}
                    aria-label={t('header.more', 'Ещё')}
                  >
                    {t('header.more', 'Ещё')}
                    <ChevronDown className="h-4 w-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    {overflow.map((item) => (
                      <DropdownMenuItem key={item.id} asChild>
                        <Link to={item.href} className="flex items-center gap-2" onClick={navItemClick(item)}>
                          <item.icon className="h-4 w-4" />
                          {t(item.labelKey, item.labelFallback)}
                          {navItemExtras(item)}
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          ) : (
            publicLinks.map((link) => (
              link.isInternal && location.pathname !== '/' ? (
                <a key={link.label} href={'/' + link.href} className={navLinkClass}>
                  {link.label}
                </a>
              ) : (
                <Link key={link.label} to={link.href.replace('/#', '#')} className={navLinkClass}>
                  {link.label}
                </Link>
              )
            ))
          )}
          {isLoggedIn && (
            <button
              type="button"
              onClick={() => setIsSearchOpen(true)}
              aria-label={t('search.open', 'Поиск')}
              title={t('search.open', 'Поиск') + ' (/)'}
              className="p-2.5 min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <Search className="w-5 h-5" />
            </button>
          )}
          {isLoggedIn && showDeferredControls && <Suspense fallback={null}><MessengerNotifier /></Suspense>}
          {isLoggedIn && showDeferredControls && <Suspense fallback={null}><NotificationsViewer /></Suspense>}
          {showDeferredControls && <Suspense fallback={null}><LanguageSwitcher /></Suspense>}
        </nav>

        {/* CTA Button */}
        <div className="hidden md:flex items-center gap-4">
          {!isLoggedIn ? (
            <Link to="/contacts">
              <span
                className={`inline-flex h-10 items-center justify-center rounded-full px-6 py-2.5 text-sm font-medium transition-all duration-300 ${isScrolled
                  ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                  : 'bg-secondary text-secondary-foreground hover:bg-secondary/90'
                  }`}
              >
                {t('header.contacts')}
              </span>
            </Link>
          ) : (
            <>
              <CompanySwitcher enabled={isLoggedIn} />
              <Link to="/myprofile">
                <span className="inline-flex h-10 items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground">
                  <UserCircle className="w-5 h-5" />
                  <span>{t('header.profile')}</span>
                </span>
              </Link>
            </>
          )}
        </div>

        {/* Mobile Menu Toggle */}
        <button
          type="button"
          aria-label="Toggle mobile navigation menu"
          className="md:hidden min-h-[44px] min-w-[44px] p-2.5 flex items-center justify-center rounded-xl transition-colors text-foreground hover:bg-accent/50"
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
        >
          {isMobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>

      {/* Mobile Menu Backdrop & Drawer */}
      {isMobileMenuOpen && (
        <>
          <div
            className="md:hidden fixed inset-0 top-[65px] bg-black/40 backdrop-blur-xs z-40 animate-fade-in"
            onClick={() => setIsMobileMenuOpen(false)}
          />
          <div className="md:hidden absolute top-full left-0 right-0 z-50 glass shadow-elevated animate-fade-in border-b border-border/40">
            <nav className="container-custom py-6 flex flex-col gap-2 max-h-[80vh] overflow-y-auto">
              {isLoggedIn
                ? <>
                  <div className="px-2 pb-2">
                    <CompanySwitcher enabled={isLoggedIn} />
                  </div>
                  {employeeNav.map((item) => (
                    <Link
                      key={item.id}
                      to={item.href}
                      className={`${mobileLinkClass} gap-3`}
                      onClick={() => { navItemClick(item)?.(); setIsMobileMenuOpen(false); }}
                    >
                      <item.icon className="h-4 w-4 shrink-0" />
                      {t(item.labelKey, item.labelFallback)}
                      {navItemExtras(item)}
                    </Link>
                  ))}
                </>
                : publicLinks.map((link) => (
                  link.isInternal && location.pathname !== '/' ? (
                    <a
                      key={link.label}
                      href={'/' + link.href}
                      className={mobileLinkClass}
                      onClick={() => setIsMobileMenuOpen(false)}
                    >
                      {link.label}
                    </a>
                  ) : (
                    <Link
                      key={link.label}
                      to={link.href.replace('/#', '#')}
                      className={mobileLinkClass}
                      onClick={() => setIsMobileMenuOpen(false)}
                    >
                      {link.label}
                    </Link>
                  )
                ))}
              {isLoggedIn && (
                <button
                  type="button"
                  onClick={() => { setIsMobileMenuOpen(false); setIsSearchOpen(true); }}
                  className="flex items-center gap-3 min-h-[44px] px-4 py-3 rounded-xl text-foreground font-medium hover:bg-accent/60 hover:text-primary transition-colors text-base w-full text-left"
                >
                  <Search className="w-5 h-5 shrink-0" />
                  <span>{t('search.open', 'Поиск')}</span>
                </button>
              )}
              <div className="flex gap-4 items-center px-4 py-2 mt-1">
                {isLoggedIn && showDeferredControls && <Suspense fallback={null}><NotificationsViewer /></Suspense>}
                {showDeferredControls && <Suspense fallback={null}><LanguageSwitcher /></Suspense>}
              </div>
              {!isLoggedIn ? (
                <Link to="/contacts" onClick={() => setIsMobileMenuOpen(false)} className="mt-2">
                  <span className="btn-primary inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-4 py-3 text-base font-semibold shadow-md">
                    {t('header.contacts')}
                  </span>
                </Link>
              ) : (
                <Link to="/myprofile" onClick={() => setIsMobileMenuOpen(false)} className="mt-2">
                  <span className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-input bg-background px-4 py-3 text-base font-semibold transition-colors hover:bg-accent hover:text-accent-foreground shadow-2xs">
                    <UserCircle className="w-5 h-5" />
                    {t('header.profile')}
                  </span>
                </Link>
              )}
            </nav>
          </div>
        </>
      )}

      {isLoggedIn && <ArchivedCompanyBanner />}

      {isLoggedIn && (
        <Suspense fallback={null}>
          <CreateTaskModal
            open={isCreateOpen}
            onOpenChange={(next) => { if (!next) closeCreateTask(); }}
            defaultDepartment={createDefaults.department}
            defaultProject={createDefaults.project}
          />
        </Suspense>
      )}

      {isLoggedIn && isSearchOpen && (
        <Suspense fallback={null}>
          <GlobalSearch open={isSearchOpen} onOpenChange={setIsSearchOpen} />
        </Suspense>
      )}
    </header>
  );
};
