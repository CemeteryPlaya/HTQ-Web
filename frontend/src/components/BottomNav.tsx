import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';
import { useContractsFreeze } from '@/hooks/useContractsFreeze';
import { bottomNavItems } from '@/app/navigation/navItems';
import { UserCircle } from 'lucide-react';

export const BottomNav = () => {
    const { t } = useTranslation();
    const location = useLocation();
    const { activeProfile, isLoggedIn } = useActiveProfile({
        staleTime: 5 * 60 * 1000, // 5 minutes
    });
    const permissions = usePermissions();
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
        hasSites: permissions.can('hr.sites', 'view'),
        contractsFrozen,
    });

    // Профиль — не раздел навигации, а точка входа в личный кабинет, поэтому
    // он не в общем списке и всегда стоит первым.
    const navItems = [
        { to: '/myprofile', icon: UserCircle, label: t('profile.title', 'Профиль') },
        ...items.map((item) => ({
            to: item.href,
            icon: item.icon,
            label: t(item.labelKey, item.labelFallback),
        })),
    ];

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
            <div className="fixed bottom-0 left-0 right-0 z-50 flex items-center justify-around bg-background/95 px-1 py-1.5 pb-safe backdrop-blur-lg border-t border-border/60 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] md:hidden">
            {navItems.map((item) => {
                const active = location.pathname.startsWith(item.to);
                return (
                    <Link
                        key={item.to}
                        to={item.to}
                        className={`flex flex-col items-center justify-center gap-1 min-w-[48px] min-h-[44px] px-1 py-1 rounded-xl transition-all active:scale-95 ${
                            active ? 'text-primary font-bold' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        <div className={`p-1 rounded-xl transition-colors ${active ? 'bg-primary/15 text-primary' : ''}`}>
                            <item.icon className={`h-5 w-5 ${active ? 'fill-primary/20 stroke-[2.5]' : ''}`} />
                        </div>
                        <span className="text-[10px] font-medium leading-none text-center">{item.label}</span>
                    </Link>
                );
            })}
            </div>
        </>
    );
};
