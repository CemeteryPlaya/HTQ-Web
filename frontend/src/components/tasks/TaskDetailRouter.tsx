import React from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { TasksLayout } from '@/components/tasks/TasksLayout';
import { useMarkSeen } from '@/features/tasks/board/hooks/useBoard';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';

import HRTaskDetail from '@/pages/hr/HRTaskDetail';
import EmployeeTaskDetail from '@/pages/hr/EmployeeTaskDetail';

export const TaskDetailRouter: React.FC = () => {
    const { t } = useTranslation();
    const { activeProfile, isLoading } = useActiveProfile();
    const permissions = usePermissions();
    const { id } = useParams<{ id: string }>();
    // Задачу открыли — на личной доске она больше не «новая» (K-28).
    useMarkSeen(Number(id) || null);
    // Раньше это был type guard над профилем; теперь права приходят
    // отдельно, поэтому проверка на наличие профиля стала явной.
    const isRegularEmployee = permissions.atLeast('tasks', 'read') && !permissions.atLeast('tasks', 'admin');

    // Заглушка — внутри раздела, как у HRTaskDetail: меню и «Назад в профиль» видны сразу.
    if (isLoading) {
        return (
            <TasksLayout title={t('tasks.pages.detail.loading')}>
                <div className="flex justify-center items-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
            </TasksLayout>
        );
    }

    if (activeProfile && isRegularEmployee) {
        return <EmployeeTaskDetail profile={activeProfile} />;
    }

    return <HRTaskDetail />;
};
