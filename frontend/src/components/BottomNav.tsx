import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';
import { useContractsFreeze } from '@/hooks/useContractsFreeze';
import { bottomNavItems } from '@/app/navigation/navItems';
import { MoreHorizontal, UserCircle } from 'lucide-react';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

/** Сколько вкладок помещается в нижнюю панель вместе с «Ещё». */
const MAX_TABS = 5;

export const BottomNav = () => {
    const { t } = useTranslation();
    const location = useLocation();
    const { activeProfile, isLoggedIn } = useActiveProfile({
        staleTime: 5 * 60 * 1000, // 5 minutes
    });
    const permissions = usePermissions();
    const [moreOpen, setMoreOpen] = useState(false);
    // «Договоры» после переноса в БЗО — архив в меню «Закупок и оплат» (A6.2).
    const { frozen: contractsFrozen } = useContractsFreeze();

    if (!isLoggedIn || !activeProfile) {
        return null;
    }

    // Комната видеоконференции (`/room/<id>`, и лобби, и сам звонок) рисует
    // собственную полноэкранную панель управления снизу — плавающую кнопку
    // «Завершить» и переключатели микрофона/камеры. Эта панель смонтирована
    // здесь же, в App.tsx, но z-50 против z-40 у панели звонка: она перехватывала
    // клики поверх неё, и нажатие на «Завершить» на самом деле попадало в
    // ссылку «Чаты» под ней — проверено определением элемента в точке экрана.
    // Разговор занимает весь экран и всё внимание, так что на время нахождения
    // в комнате нижнюю навигацию просто не показываем — самый надёжный способ
    // развести два fixed-слоя, не гадая с z-index и отступами под все ширины.
    if (location.pathname.startsWith('/room/')) {
        return null;
    }

    // Разделы берём из общего с шапкой списка (app/navigation/navItems) —
    // раньше здесь был свой, и наборы разошлись: тут не было договоров и
    // согласований, в шапке — чатов, почты и файлов.
    const items = bottomNavItems({
        isEditor: permissions.atLeast('cms', 'write'),
        isHr: permissions.atLeast('hr', 'read'),
        hasTasks: permissions.atLeast('tasks', 'read'),
        hasDepartment: Boolean(activeProfile.department),
        hasMessenger: permissions.atLeast('messenger', 'read'),
        hasMail: permissions.atLeast('mail', 'read'),
        hasBpp: permissions.atLeast('bpp', 'read'),
        hasTender: permissions.atLeast('tender', 'read'),
        hasPayroll: permissions.atLeast('payroll', 'read'),
        contractsFrozen,
    });

    // Профиль — не раздел навигации, а точка входа в личный кабинет, поэтому
    // он не в общем списке и всегда стоит первым.
    const navItems = [
        // Короткая подпись: «Мой профиль» на вкладку шириной в пятую часть экрана не помещается.
        { to: '/myprofile', icon: UserCircle, label: t('nav.profile', 'Профиль') },
        ...items.map((item) => ({
            to: item.href,
            icon: item.icon,
            label: t(item.labelKey, item.labelFallback),
        })),
    ];

    // Не больше пяти вкладок (аудит 29.11.2026, mb-02): на узком экране девять
    // значков с подписями 10 px не читаются и в них легко промахнуться. Первые
    // четыре — на виду, остальные — в листе «Ещё».
    const tabs = navItems.length > MAX_TABS ? navItems.slice(0, MAX_TABS - 1) : navItems;
    const more = navItems.length > MAX_TABS ? navItems.slice(MAX_TABS - 1) : [];
    const isActive = (to: string) => location.pathname.startsWith(to);
    const moreActive = more.some((item) => isActive(item.to));
    const tabClass = (active: boolean) =>
        `flex min-h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition-colors active:opacity-60 ${
            active ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
        }`;

    return (
        <>
            {/* Распорка в обычном потоке. BottomNav смонтирован в App.tsx сразу
                после <AppRoutes/>, поэтому этот блок оказывается в самом конце
                документа и резервирует место под фиксированную панель. Без него
                каждая страница обязана была бы помнить про собственный pb-24 —
                и любая забывшая прятала под панелью низ футера или кнопку. */}
            <div
                aria-hidden="true"
                className="md:hidden"
                style={{ height: 'calc(4.25rem + env(safe-area-inset-bottom, 0px))' }}
            />
            <nav
                aria-label={t('nav.bottom', 'Разделы')}
                className="fixed bottom-0 left-0 right-0 z-50 flex items-stretch justify-around border-t border-foreground/[0.08] bg-background/80 px-1 pt-1.5 pb-safe backdrop-blur-xl backdrop-saturate-150 md:hidden"
            >
                {tabs.map((item) => {
                    const active = isActive(item.to);
                    return (
                        <Link
                            key={item.to}
                            to={item.to}
                            aria-current={active ? 'page' : undefined}
                            className={tabClass(active)}
                        >
                            <item.icon className={`h-6 w-6 ${active ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} aria-hidden />
                            <span className={`max-w-full truncate text-[11px] leading-tight ${active ? 'font-semibold' : 'font-medium'}`}>
                                {item.label}
                            </span>
                        </Link>
                    );
                })}
                {more.length > 0 && (
                    <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
                        <SheetTrigger className={tabClass(moreActive)} aria-label={t('header.more', 'Ещё')}>
                            <MoreHorizontal className={`h-6 w-6 ${moreActive ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} aria-hidden />
                            <span className={`max-w-full truncate text-[11px] leading-tight ${moreActive ? 'font-semibold' : 'font-medium'}`}>
                                {t('header.more', 'Ещё')}
                            </span>
                        </SheetTrigger>
                        <SheetContent
                            side="bottom"
                            className="max-h-[80dvh] overflow-y-auto rounded-t-[20px] border-0 px-3 pt-7 pb-[max(1rem,env(safe-area-inset-bottom))]"
                        >
                            <span aria-hidden className="absolute left-1/2 top-2 h-[5px] w-9 -translate-x-1/2 rounded-full bg-muted-foreground/30" />
                            <SheetTitle className="px-3 pb-2 text-base">{t('header.more', 'Ещё')}</SheetTitle>
                            <div className="flex flex-col">
                                {more.map((item) => {
                                    const active = isActive(item.to);
                                    return (
                                        <Link
                                            key={item.to}
                                            to={item.to}
                                            onClick={() => setMoreOpen(false)}
                                            aria-current={active ? 'page' : undefined}
                                            className={`flex min-h-[48px] items-center gap-3 rounded-xl px-3 text-[15px] font-medium transition-colors active:bg-foreground/[0.06] ${
                                                active ? 'bg-primary/10 text-primary' : 'text-foreground'
                                            }`}
                                        >
                                            <item.icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                                            {item.label}
                                        </Link>
                                    );
                                })}
                            </div>
                        </SheetContent>
                    </Sheet>
                )}
            </nav>
        </>
    );
};
