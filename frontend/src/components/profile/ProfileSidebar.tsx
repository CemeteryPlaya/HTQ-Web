import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
    User as UserIcon,
    Settings,
    MessageSquare,
    Video,
    Mail,
    Calculator,
    Calendar,
    FolderClosed,
    CheckSquare,
    Map as MapIcon,
    BarChart3,
    Newspaper,
    Layers,
    Inbox,
    LayoutTemplate,
    Users,
    Building2,
    Briefcase,
    Clock,
    FileText,
    FileSignature,
    Gavel,
    History,
    ClipboardList,
    Stamp,
    Archive,
    KeyRound,
    Handshake,
    Link2,
    Network,
    ShieldCheck,
    UserCog,
    UserPlus,
    MessagesSquare,
    Mail as MailIcon,
    ServerCog,
    Activity,
    ExternalLink,
    Search,
    X,
    ChevronRight,
    Volume2,
    LayoutDashboard,
    type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SoundSettingsModal } from '@/components/sound/SoundSettingsModal';

import api from '@/api/client';
import { apiPath } from '@/api/endpoints';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { DjangoIcon } from '@/components/icons/DjangoIcon';
import { ServiceUnavailableDialog } from '@/components/ServiceUnavailableDialog';
import { usePermissions } from '@/hooks/usePermissions';
import { useContractsFreeze } from '@/hooks/useContractsFreeze';
import { hrNavVisible } from '@/app/navigation/hrNavAccess';
import { moduleVisible } from '@/features/bpp/core/moduleAccess';
import { bppMenuHref, bppModules } from '@/features/bpp/modules';
import { tenderMenuHref, tenderModules, tenderModuleVisible } from '@/features/tender/modules';
import { useServiceStatus } from '@/hooks/useServiceStatus';
import { grafanaSsoUrl } from '@/lib/monitoring';
import { cn } from '@/lib/utils';

type Props = {
    /**
     * Роли аккаунта. Сайдбар их больше не читает (задача 10 блока I: HR-пункты
     * открываются правами из `usePermissions`, а не кадровым уровнем), проп
     * оставлен, чтобы не трогать вызывающих — `MyProfile`/`Settings` его
     * передают.
     */
    roles?: string[];
    department?: string;
    position?: string;
};

type IconComponent = LucideIcon | React.FC<React.SVGProps<SVGSVGElement>>;

type ItemConfig = {
    id: string;
    to: string;
    icon: IconComponent;
    label: string;
    badge?: React.ReactNode;
    external?: boolean;
    /**
     * Подсвечивать и на вложенных путях (`/bpp/budgets/42` → «Бюджеты»), как
     * меню раздела (`BppLayout.isActive`). По умолчанию — только точный адрес.
     */
    matchPrefix?: boolean;
    onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
};

type ItemProps = ItemConfig & {
    searchQuery: string;
};

const SidebarItem: React.FC<ItemProps> = ({ to, icon: Icon, label, badge, external, matchPrefix, onClick }) => {
    const linkClasses = ({ isActive }: { isActive: boolean }) =>
        cn(
            'group relative flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-all duration-150 sm:min-h-0',
            'text-muted-foreground hover:bg-accent/80 hover:text-foreground',
            isActive && 'bg-primary/10 text-primary font-semibold border-l-2 border-primary pl-2.5 shadow-2xs',
        );

    const content = (
        <>
            <Icon className="h-4 w-4 shrink-0 transition-transform duration-200 group-hover:scale-110" aria-hidden />
            <span className="flex-1 truncate">{label}</span>
            {badge}
        </>
    );

    if (external) {
        return (
            <a
                href={to}
                className={cn(
                    'group flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-all duration-150',
                    'text-muted-foreground hover:bg-accent/80 hover:text-foreground',
                )}
                onClick={onClick}
            >
                {content}
            </a>
        );
    }

    return (
        <NavLink to={to} end={!matchPrefix} className={linkClasses} onClick={onClick}>
            {content}
        </NavLink>
    );
};

type SectionProps = {
    id: string;
    title: string;
    children: React.ReactNode;
    count?: number;
    forceOpen?: boolean;
};

const SECTIONS_KEY = 'htq.profileSidebar.collapsedSections';

/**
 * Сайдбар живёт только на /myprofile и /settings, поэтому каждый заход на
 * профиль монтирует его заново. Без сохранённого состояния свёрнутый раздел
 * (в HR — дюжина страниц) схлопывался обратно при каждом возврате, и до своих
 * страниц приходилось докликиваться снова.
 */
function readCollapsedSections(): Record<string, boolean> {
    if (typeof window === 'undefined') return {};
    try {
        const parsed: unknown = JSON.parse(window.localStorage.getItem(SECTIONS_KEY) ?? '{}');
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
    } catch {
        // Битый JSON или запрещённый storage — навигацию это ронять не должно.
        return {};
    }
}

function writeCollapsedSection(id: string, collapsed: boolean) {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(
            SECTIONS_KEY,
            JSON.stringify({ ...readCollapsedSections(), [id]: collapsed }),
        );
    } catch {
        // Приватный режим: выбор просто не переживёт перезагрузку страницы.
    }
}

const SidebarSection: React.FC<SectionProps> = ({ id, title, children, count, forceOpen = false }) => {
    // Разделы раскрыты по умолчанию: доступные страницы должны быть видны
    // сразу, а не после догадки, что заголовок вообще кликабелен.
    const [isOpen, setIsOpen] = useState(() => !readCollapsedSections()[id]);
    const containerRef = useRef<HTMLDivElement>(null);
    const revealRef = useRef(false);

    const expanded = forceOpen || isOpen;
    const contentId = `sidebar-section-${id}`;

    const toggle = () => {
        const next = !isOpen;
        revealRef.current = next;
        writeCollapsedSection(id, !next);
        setIsOpen(next);
    };

    // Раздел у нижнего края прокручиваемого сайдбара раскрывался за пределами
    // видимой области — со стороны это выглядело как «клик ничего не сделал».
    useEffect(() => {
        if (!expanded || !revealRef.current) return;
        revealRef.current = false;
        containerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, [expanded]);

    return (
        <div ref={containerRef} className="space-y-1">
            <button
                type="button"
                onClick={toggle}
                aria-expanded={expanded}
                aria-controls={contentId}
                className={cn(
                    'flex min-h-[44px] w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5',
                    'text-xs font-bold uppercase tracking-wider transition-colors sm:min-h-0',
                    // Раскрытое состояние помечено фоном, цветом текста, счётчиком
                    // и поворотом шеврона: по одному шеврону в 14px его не видно.
                    expanded
                        ? 'bg-accent/60 text-foreground'
                        : 'text-muted-foreground/80 hover:bg-accent/40 hover:text-foreground',
                )}
            >
                <span className="truncate">{title}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                    {count !== undefined && count > 0 && (
                        <span
                            className={cn(
                                'rounded-full px-1.5 py-0.5 text-[10px] font-semibold transition-colors',
                                expanded ? 'bg-primary/15 text-primary' : 'bg-muted/80 text-muted-foreground',
                            )}
                        >
                            {count}
                        </span>
                    )}
                    <ChevronRight
                        aria-hidden
                        className={cn(
                            'h-3.5 w-3.5 transition-transform duration-200',
                            expanded ? 'rotate-90 text-primary' : 'text-muted-foreground/70',
                        )}
                    />
                </div>
            </button>
            {expanded && (
                <nav id={contentId} className="flex flex-col gap-0.5 pl-0.5">
                    {children}
                </nav>
            )}
        </div>
    );
};

export const ProfileSidebar: React.FC<Props> = ({ department, position }) => {
    const { t } = useTranslation();
    const [searchQuery, setSearchQuery] = useState('');

    // Пункты меню открываются уровнем модуля, а не ролью. Скрытие здесь —
    // удобство, а не защита: рубеж стоит на бэкенде и на гейте маршрута.
    const permissions = usePermissions();
    const editor = permissions.atLeast('cms', 'write');
    const hrManager = permissions.atLeast('hr', 'read');
    const admin = permissions.atLeast('users', 'admin');
    const elevated = permissions.atLeast('tasks', 'admin');
    const hasTasksAccess = permissions.atLeast('tasks', 'read');
    const hasMessenger = permissions.atLeast('messenger', 'read');
    const hasConference = permissions.atLeast('conference', 'read');
    const hasMail = permissions.atLeast('mail', 'read');
    // Ссылки модерации — по уровню ИХ модулей, ровно как требуют маршруты
    // /admin/chats (messenger:admin) и /admin/mailboxes (mail:admin), а не по
    // users:admin: держатель services-admin без users:admin иначе ссылок не
    // видел бы, а users:admin без services-admin получал бы 403 (финальное
    // ревью блока L, M-3).
    const chatsAdmin = permissions.atLeast('messenger', 'admin');
    const mailboxesAdmin = permissions.atLeast('mail', 'admin');
    // Раздел «Закупки и оплаты» закрыт гейтом маршрута `/bpp/*` (`bpp:read`),
    // поэтому его пункты без уровня модуля не показываем, даже если узел
    // подмодуля (`project`, `refdata`) открыт сам по себе.
    const hasBpp = permissions.atLeast('bpp', 'read');
    // Раздел «Тендеры» — гейт маршрута `/tender/*` (`tender:read`).
    const hasTender = permissions.atLeast('tender', 'read');
    // «Начисления» — гейт маршрута `/payroll` (`payroll:read`): бухгалтер, ФД.
    const hasPayroll = permissions.atLeast('payroll', 'read');
    // «Договоры» заморожены после переноса в БЗО (A6.2) — тогда это архив,
    // и подпись та же, что в шапке (`navItems.labelled`).
    const { frozen: contractsFrozen } = useContractsFreeze();
    // Кадровые пункты — по тому же правилу, что и навигация самого HR-модуля
    // (`HRLayout`): `hrNavVisible` читает права из `usePermissions`, а не
    // кадровый уровень (задача 10 блока I). Администратор платформы видит
    // всё — как и раньше.
    const showHrItem = (route: string) => admin || hrNavVisible(permissions, route);

    const { isDisabled } = useServiceStatus();
    const [blockedService, setBlockedService] = useState<string | null>(null);
    const gateService = (service: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
        if (isDisabled(service)) {
            e.preventDefault();
            setBlockedService(service);
        }
    };

    // Construct section items
    const accountItems: ItemConfig[] = useMemo(() => [
        { id: 'profile', to: '/myprofile', icon: UserIcon, label: t('profile.sidebar.myProfile') },
        { id: 'settings', to: '/settings', icon: Settings, label: t('profile.sidebar.settings') },
    ], [t]);

    const communicationItems: ItemConfig[] = useMemo(() => [
        ...(hasMessenger ? [{ id: 'messenger', to: '/messenger', icon: MessageSquare, label: t('profile.sidebar.messenger', 'Мессенджер') }] : []),
        ...(hasConference ? [
            { id: 'conference', to: '/conference', icon: Video, label: t('profile.sidebar.conference', 'Видеоконференция'), onClick: gateService('conference') },
            { id: 'conference-history', to: '/conference/history', icon: History, label: t('profile.sidebar.conferenceHistory', 'История конференций'), onClick: gateService('conference') },
        ] : []),
        ...(hasMail ? [{ id: 'email', to: '/email', icon: Mail, label: t('profile.sidebar.email', 'Почта') }] : []),
        // `isDisabled` В ЗАВИСИМОСТЯХ ОБЯЗАТЕЛЕН. Без него мемо считался один раз,
        // на первом рендере — когда ответ реестра ещё не пришёл и действовал
        // локальный фолбэк. Обработчик клика застывал на том состоянии и
        // блокировал раздел навсегда, даже после успешного ответа: именно так
        // «Видеоконференция» показывала «Функция временно отключена» при
        // включённом сервисе.
    ], [t, isDisabled, hasMessenger, hasConference, hasMail]);

    const workItems: ItemConfig[] = useMemo(() => {
        const items: ItemConfig[] = [
            { id: 'calendar', to: '/calendar', icon: Calendar, label: t('profile.sidebar.calendar', 'Календарь') },
            { id: 'files', to: '/files', icon: FolderClosed, label: t('profile.sidebar.departmentFiles', 'Файлы отдела') },
        ];
        if (hasTasksAccess) {
            items.push({ id: 'tasks', to: '/tasks', icon: CheckSquare, label: t('tasks.nav.tasks') });
        }
        if (hasTasksAccess && elevated) {
            items.push(
                { id: 'roadmap', to: '/tasks/roadmap', icon: MapIcon, label: t('tasks.nav.roadmap') },
                { id: 'manage-projects', to: '/manage/projects', icon: Layers, label: t('tasks.nav.projects', 'Проекты') },
                { id: 'reports', to: '/tasks/reports', icon: BarChart3, label: t('tasks.nav.reports') },
            );
        }
        // ⚠️ «Запросы» — конструктор форм (apps.approvals), который согласует
        // свои же формы; это НЕ «Заявки на закупку» модуля БЗО и не очередь
        // согласований. Поэтому пункт остаётся в «Работе», а «Договоры» и
        // «Согласования», жившие здесь до Phase 10.1, переехали в блок
        // «Подтверждения» ниже (`approvalItems`) — вместе с меню модуля.
        items.push({ id: 'requests', to: '/requests', icon: ClipboardList, label: t('profile.sidebar.requests', 'Запросы') });
        return items;
    }, [t, hasTasksAccess, elevated]);

    /**
     * Блок «Подтверждения» (Phase 10.1, решение 05.10): всё, что про
     * утверждение денег и документов, — в одном месте, а не врозь по
     * «Работе» и шапке. Сайдбар по-прежнему ведёт свой список и НЕ читает
     * `app/navigation/navItems.ts`; ключи подписей те же, что там и в
     * `BppLayout`, чтобы раздел не назывался в разных местах по-разному.
     *
     * - «Мои согласования» — ОБЩАЯ очередь `/signoff` (документы модуля,
     *   кадровые, запросы); видна всем, как прежний пункт «Согласования».
     * - Меню раздела «Закупки и оплаты» — из того же реестра подмодулей и по
     *   тем же правам (`moduleVisible`), что левое меню `BppLayout`, поэтому
     *   новый подмодуль появится здесь сам. Модульный пункт «Мои согласования»
     *   (`/bpp/approvals`) пропущен: его заменяет общая очередь выше.
     *   Тендерный модуль здесь не живёт — у него свой блок (`tenderItems`).
     * - «Архив договоров» (`/contracts`) — последним; маршрут без гейта модуля,
     *   поэтому виден всем, как прежний пункт «Договоры». Пока раздел у компании
     *   не заморожен, он ещё живой и подписан «Договоры».
     */
    const approvalItems: ItemConfig[] = useMemo(() => {
        const items: ItemConfig[] = [
            { id: 'signoff', to: '/signoff', icon: Stamp, label: t('profile.sidebar.myApprovals', 'Мои согласования') },
        ];
        if (hasBpp) {
            for (const module of bppModules) {
                if (!module.menu || module.key === 'approvals') continue;
                if (!moduleVisible(module, permissions)) continue;
                items.push({
                    id: `bpp-${module.key}`,
                    to: bppMenuHref(module.menu.path),
                    icon: module.menu.icon ?? FileText,
                    label: t(module.menu.labelKey, module.menu.labelFallback),
                    matchPrefix: true,
                });
            }
        }
        // «Начисления» — тоже про деньги: премии и командировки, переданные
        // кадрами в бухгалтерию.
        if (hasPayroll) {
            items.push({ id: 'payroll', to: '/payroll', icon: Calculator, label: t('payroll.nav.title', 'Начисления') });
        }
        // До заморозки рядом с «Договорами» модуля стоял бы второй пункт
        // «Договоры» — старый раздел называется «Прежние договоры».
        items.push(contractsFrozen
            ? { id: 'contracts', to: '/contracts', icon: Archive, label: t('contracts.nav.archive', 'Архив договоров') }
            : hasBpp
                ? { id: 'contracts', to: '/contracts', icon: FileSignature, label: t('contracts.nav.legacy', 'Прежние договоры') }
                : { id: 'contracts', to: '/contracts', icon: FileSignature, label: t('contracts.nav.title', 'Договоры') });
        return items;
    }, [t, hasBpp, hasPayroll, permissions, contractsFrozen]);

    /**
     * Блок «Тендерные закупки» (`/tender/*`) — отдельный от «Подтверждений»:
     * тендер — это подбор поставщика, а не утверждение денег. Пункты — меню
     * подразделов из того же реестра и по тем же правам (`tenderModuleVisible`),
     * что левое меню `TenderLayout`, поэтому новый подраздел появится здесь сам.
     */
    const tenderItems: ItemConfig[] = useMemo(() => {
        if (!hasTender) return [];
        const items: ItemConfig[] = [];
        for (const module of tenderModules) {
            if (!module.menu || !tenderModuleVisible(module, permissions)) continue;
            items.push({
                id: `tender-${module.key}`,
                to: tenderMenuHref(module.menu.path),
                icon: module.menu.icon ?? Gavel,
                label: t(module.menu.labelKey, module.menu.labelFallback),
                matchPrefix: true,
            });
        }
        return items;
    }, [t, hasTender, permissions]);

    const contentItems: ItemConfig[] = useMemo(() => {
        if (!editor) return [];
        return [
            { id: 'home', to: '/manage/home', icon: LayoutTemplate, label: t('profile.sidebar.manageHome', 'Главная страница') },
            { id: 'news', to: '/manage/news', icon: Newspaper, label: t('profile.sidebar.manageNews') },
            { id: 'contacts', to: '/manage/contacts', icon: Inbox, label: t('profile.sidebar.contactRequests'), badge: <UnreadContactsBadge /> },
        ];
    }, [t, editor]);

    const hrItems: ItemConfig[] = useMemo(() => {
        if (!hrManager) return [];
        const items: ItemConfig[] = [];
        if (showHrItem('/hr/employees')) items.push({ id: 'hr-employees', to: '/hr/employees', icon: Users, label: t('hr.nav.employees') });
        if (showHrItem('/hr/departments')) items.push({ id: 'hr-departments', to: '/hr/departments', icon: Building2, label: t('hr.nav.structure') });
        if (showHrItem('/hr/positions')) items.push({ id: 'hr-positions', to: '/hr/positions', icon: Briefcase, label: t('hr.nav.positions') });
        if (showHrItem('/hr/org-chart')) items.push({ id: 'hr-org', to: '/hr/org-chart', icon: Network, label: t('hr.nav.orgChart') });
        if (showHrItem('/hr/pmo')) items.push({ id: 'hr-pmo', to: '/hr/pmo', icon: Handshake, label: t('hr.nav.pmo') });
        if (showHrItem('/hr/share-links')) items.push({ id: 'hr-share', to: '/hr/share-links', icon: Link2, label: t('hr.nav.shareLinks') });
        if (showHrItem('/hr/time-tracking')) items.push({ id: 'hr-time', to: '/hr/time-tracking', icon: Clock, label: t('hr.nav.timeTracking') });
        if (showHrItem('/hr/recruitment')) items.push({ id: 'hr-recruitment', to: '/hr/recruitment', icon: ClipboardList, label: t('hr.nav.recruitment') });
        if (showHrItem('/hr/archive')) items.push({ id: 'hr-archive', to: '/hr/archive', icon: Archive, label: t('hr.nav.archive') });
        if (showHrItem('/hr/documents')) items.push({ id: 'hr-docs', to: '/hr/documents', icon: FileText, label: t('hr.nav.documents') });
        if (showHrItem('/hr/history')) items.push({ id: 'hr-history', to: '/hr/history', icon: History, label: t('hr.nav.history') });
        if (showHrItem('/hr/accounts')) items.push({ id: 'hr-accounts', to: '/hr/accounts', icon: KeyRound, label: t('hr.nav.accounts') });
        return items;
    }, [t, hrManager, admin, permissions]);

    const adminItems: ItemConfig[] = useMemo(() => {
        // «Сводка группы» держит СВОЙ гейт, отдельный от остального списка:
        // маршрут /holding и обе ручки-читателя требуют только `hr:read`
        // (routeDefinitions.ts: `requires: { module: 'hr', level: 'read' }`),
        // а не уровень платформенного администратора — тот же уровень, что
        // уже открывает кадровые пункты в hrItems выше (`hrManager`). Держать
        // ссылку видимой только для `admin` пряталo бы её от кадрового
        // руководителя холдинга, которому сервер отвечает 200. Место пункта
        // в списке — то же, что и раньше (внутри adminItems, между
        // «Компании группы» и «Роли и права»): меняется условие показа, а не
        // местоположение.
        if (!admin && !hrManager && !chatsAdmin && !mailboxesAdmin) return [];
        const items: ItemConfig[] = [];
        if (admin) {
            items.push(
                { id: 'admin-users', to: '/admin/users', icon: UserCog, label: t('profile.sidebar.manageUsers', 'Управление пользователями') },
                { id: 'companies', to: '/companies', icon: Building2, label: t('profile.sidebar.companies', 'Компании группы') },
            );
        }
        if (admin || hrManager) {
            items.push({ id: 'holding', to: '/holding', icon: LayoutDashboard, label: t('profile.sidebar.holding', 'Сводка группы') });
        }
        if (admin) {
            items.push(
                // Каталог ролей. Страница существовала с самой стадии 2, но ссылки
                // на неё не было нигде — до неё можно было добраться только набрав
                // адрес руками, то есть для всех, кроме автора, её не существовало.
                { id: 'access-roles', to: '/access/roles', icon: ShieldCheck, label: t('profile.sidebar.accessRoles', 'Роли и права') },
                { id: 'admin-registrations', to: '/admin/registrations', icon: UserPlus, label: t('profile.sidebar.registrations'), badge: <PendingRegistrationsBadge /> },
            );
        }
        if (chatsAdmin) {
            items.push({ id: 'admin-chats', to: '/admin/chats', icon: MessagesSquare, label: t('profile.sidebar.manageChats', 'Управление чатами') });
        }
        if (mailboxesAdmin) {
            items.push({ id: 'admin-mailboxes', to: '/admin/mailboxes', icon: MailIcon, label: t('profile.sidebar.manageMailboxes', 'Корпоративные ящики') });
        }
        if (!admin) return items;
        items.push(
            { id: 'admin-infra', to: '/admin/infrastructure', icon: ServerCog, label: t('profile.sidebar.infrastructure', 'Инфраструктура') },
            {
                id: 'admin-django',
                to: '/django-admin/',
                icon: DjangoIcon,
                label: t('profile.sidebar.djangoAdmin', 'Админка Django'),
                badge: <ExternalLink className="h-3 w-3 text-muted-foreground" />,
                external: true,
            },
        );
        return items;
    }, [t, admin, hrManager, chatsAdmin, mailboxesAdmin]);

    const monitoringItems: ItemConfig[] = useMemo(() => {
        if (!admin) return [];
        return [
            { id: 'grafana', to: grafanaSsoUrl(), icon: Activity, label: 'Grafana', badge: <ExternalLink className="h-3 w-3 text-muted-foreground" />, external: true },
            { id: 'prometheus', to: '/prometheus', icon: BarChart3, label: 'Prometheus', badge: <ExternalLink className="h-3 w-3 text-muted-foreground" />, external: true },
        ];
    }, [admin]);

    // Filtering logic
    const filterFn = (items: ItemConfig[]) => {
        if (!searchQuery.trim()) return items;
        const q = searchQuery.toLowerCase();
        return items.filter(item => item.label.toLowerCase().includes(q));
    };

    const filteredAccount = filterFn(accountItems);
    const filteredComm = filterFn(communicationItems);
    const filteredWork = filterFn(workItems);
    const filteredApprovals = filterFn(approvalItems);
    const filteredTender = filterFn(tenderItems);
    const filteredContent = filterFn(contentItems);
    const filteredHr = filterFn(hrItems);
    const filteredAdmin = filterFn(adminItems);
    const filteredMonitoring = filterFn(monitoringItems);

    const totalResults = filteredAccount.length + filteredComm.length + filteredWork.length +
        filteredApprovals.length + filteredTender.length + filteredContent.length + filteredHr.length + filteredAdmin.length + filteredMonitoring.length;

    const isSearching = Boolean(searchQuery.trim());

    return (
        <aside className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto rounded-2xl border bg-card p-3 shadow-xs space-y-4 scrollbar-thin">
            {/* Quick Search */}
            <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t('common.search', 'Поиск по меню...')}
                    className="h-8.5 pl-8 pr-7 text-xs bg-muted/40 border-muted focus-visible:bg-background rounded-lg transition-colors"
                />
                {searchQuery && (
                    <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground p-0.5 rounded-sm"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>

            {isSearching && totalResults === 0 && (
                <div className="py-6 text-center text-xs text-muted-foreground">
                    {t('common.nothingFound')}
                </div>
            )}

            {/* Account Section */}
            {filteredAccount.length > 0 && (
                <SidebarSection id="account" title={t('profile.sidebar.account')} count={filteredAccount.length} forceOpen={isSearching}>
                    {filteredAccount.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Communications Section */}
            {filteredComm.length > 0 && (
                <SidebarSection id="communications" title={t('profile.sidebar.sectionCommunications', 'Коммуникации')} count={filteredComm.length} forceOpen={isSearching}>
                    {filteredComm.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Work Section */}
            {filteredWork.length > 0 && (
                <SidebarSection id="work" title={t('profile.sidebar.sectionWork', 'Работа')} count={filteredWork.length} forceOpen={isSearching}>
                    {filteredWork.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Approvals Section — документы модуля, очередь согласований, архив */}
            {filteredApprovals.length > 0 && (
                <SidebarSection id="approvals" title={t('profile.sidebar.sectionApprovals', 'Подтверждения')} count={filteredApprovals.length} forceOpen={isSearching}>
                    {filteredApprovals.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Tender Section — подразделы тендерного модуля */}
            {filteredTender.length > 0 && (
                <SidebarSection id="tender" title={t('profile.sidebar.sectionTender', 'Тендерные закупки')} count={filteredTender.length} forceOpen={isSearching}>
                    {filteredTender.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Content Section */}
            {filteredContent.length > 0 && (
                <SidebarSection id="content" title={t('profile.sidebar.editor')} count={filteredContent.length} forceOpen={isSearching}>
                    {filteredContent.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* HR Section */}
            {filteredHr.length > 0 && (
                <SidebarSection id="hr" title={t('profile.sidebar.hrManagement')} count={filteredHr.length} forceOpen={isSearching}>
                    {filteredHr.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Admin Section */}
            {filteredAdmin.length > 0 && (
                <SidebarSection id="admin" title={t('profile.sidebar.adminTools')} count={filteredAdmin.length} forceOpen={isSearching}>
                    {filteredAdmin.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Monitoring Section */}
            {filteredMonitoring.length > 0 && (
                <SidebarSection id="monitoring" title={t('profile.sidebar.monitoring', 'Мониторинг')} count={filteredMonitoring.length} forceOpen={isSearching}>
                    {filteredMonitoring.map((item) => (
                        <SidebarItem key={item.id} {...item} searchQuery={searchQuery} />
                    ))}
                </SidebarSection>
            )}

            {/* Quick sound control */}
            <div className="pt-2 mt-auto border-t border-border/40">
                <SoundSettingsModal
                    trigger={
                        <button
                            type="button"
                            className="group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-accent/80 hover:text-foreground transition-all duration-150"
                        >
                            <Volume2 className="h-4 w-4 shrink-0 transition-transform duration-200 group-hover:scale-110" />
                            <span className="flex-1 truncate text-left">{t('sound.title', 'Звуки уведомлений')}</span>
                        </button>
                    }
                />
            </div>

            {blockedService && (
                <ServiceUnavailableDialog
                    service={blockedService}
                    open={Boolean(blockedService)}
                    onOpenChange={(open) => {
                        if (!open) setBlockedService(null);
                    }}
                />
            )}
        </aside>
    );
};

export default ProfileSidebar;

// ── Badges ───────────────────────────────────────────────────────────────────

const UnreadContactsBadge: React.FC = () => {
    const { data, error } = useQuery({
        queryKey: ['contact-requests-stats'],
        queryFn: async () => {
            const res = await api.get(apiPath('cms', 'contact-requests/stats/'));
            return res.data;
        },
        retry: false,
        refetchInterval: 30000,
    });

    if (error) return null;
    const count = data?.unhandled ?? 0;
    if (!count) return null;
    return <Badge className="ml-auto h-5 px-1.5 text-[10px] bg-primary text-primary-foreground">{count}</Badge>;
};

const PendingRegistrationsBadge: React.FC = () => {
    const { data, error } = useQuery({
        queryKey: ['pending-registrations-count'],
        queryFn: async () => {
            const res = await api.get('users/v1/pending-registrations/');
            return res.data;
        },
        retry: false,
        refetchInterval: 30000,
    });

    if (error) return null;
    const count = Array.isArray(data) ? data.length : 0;
    if (!count) return null;
    return <Badge variant="destructive" className="ml-auto h-5 px-1.5 text-[10px] animate-pulse">{count}</Badge>;
};
