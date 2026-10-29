import React, { useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { markTaskSeen } from '@/api/tasks';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';

import HRTaskDetail from '@/pages/hr/HRTaskDetail';
import EmployeeTaskDetail from '@/pages/hr/EmployeeTaskDetail';

export const TaskDetailRouter: React.FC = () => {
    const { id } = useParams<{ id: string }>();
    const { activeProfile, isLoading } = useActiveProfile();
    const permissions = usePermissions();
    // Раньше это был type guard над профилем; теперь права приходят
    // отдельно, поэтому проверка на наличие профиля стала явной.
    const isRegularEmployee = permissions.atLeast('tasks', 'read') && !permissions.atLeast('tasks', 'admin');

    // Открыл задачу — гасим признак «новая» (канбан K2.5). Здесь, а не в
    // страницах: одно место для обеих. Без условия «я исполнитель» — сервер
    // сам ничего не делает, если строки нет. Страж от двойного эффекта
    // StrictMode: один вызов на id. Признак второстепенный — ошибку не
    // показываем. В архивной компании запись отвергается 403 с тостом
    // «только чтение», поэтому ждём прав и в архиве не зовём.
    const seenFor = useRef<string | null>(null);
    const { isLoading: permissionsLoading, companyArchived } = permissions;
    useEffect(() => {
        if (!id || permissionsLoading || companyArchived || seenFor.current === id) return;
        seenFor.current = id;
        void markTaskSeen(id).catch(() => undefined);
    }, [id, permissionsLoading, companyArchived]);

    if (isLoading) {
        return (
            <div className="flex justify-center items-center py-12">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
        );
    }

    if (activeProfile && isRegularEmployee) {
        return <EmployeeTaskDetail profile={activeProfile} />;
    }

    return <HRTaskDetail />;
};
