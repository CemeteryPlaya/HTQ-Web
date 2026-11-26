import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  UserPlus,
  Building2,
  Briefcase,
  Sparkles,
  ChevronDown,
  Users,
  BriefcaseBusiness,
  FileCheck,
  PlusCircle,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePermissions } from '@/hooks/usePermissions';
import api from '@/api/client';
import { countHrList } from '@/api/hr';

export const HRQuickActionsBar: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const permissions = usePermissions();
  // Плитка ведёт на создание сотрудника — тот же узел и признак, что
  // проверяет бэкенд (`EMPLOYEES_CREATE` → `hr.employees: create`,
  // apps/hr/legacy_roles.py). Ранее читалось из `useHRLevel().canCreateEmployee`.
  const canCreateEmployee = permissions.can('hr.employees', 'create');

  // Счётчики панели. Сотрудники и должности — постраничные списки, поэтому
  // число берётся из `total`, а не из длины первой страницы: раньше «Сотрудников»
  // и «Должностей» упирались в 20 (лимит страницы по умолчанию). Сотрудники —
  // только работающие, как и подзаголовок реестра.
  const { data: stats } = useQuery({
    queryKey: ['hr-quick-stats'],
    queryFn: async () => {
      const [empRes, deptRes, posRes] = await Promise.allSettled([
        countHrList('employees/', { status: 'active' }),
        api.get('hr/v1/departments/'),
        countHrList('positions/'),
      ]);
      const count = (res: PromiseSettledResult<number | null>) =>
        res.status === 'fulfilled' ? res.value : null;
      return {
        employeesCount: count(empRes),
        departmentsCount: deptRes.status === 'fulfilled' && Array.isArray(deptRes.value.data)
          ? deptRes.value.data.length : null,
        positionsCount: count(posRes),
      };
    },
    staleTime: 60000,
  });

  return (
    <div className="rounded-3xl border bg-card/90 p-4 shadow-2xs transition-all mb-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Left: HR Quick Stats & Badges */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 pr-2 border-r border-border/60">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              {t('hr.quickActions.title')}
            </span>
          </div>

          {stats && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {stats.employeesCount != null && (
                <span className="flex items-center gap-1.5 bg-muted/60 px-2.5 py-1 rounded-lg font-medium text-foreground">
                  <Users className="h-3.5 w-3.5 text-primary" />
                  {t('hr.quickActions.employeesCount')} <strong className="font-semibold">{stats.employeesCount}</strong>
                </span>
              )}
              {stats.departmentsCount != null && (
                <span className="flex items-center gap-1.5 bg-muted/60 px-2.5 py-1 rounded-lg font-medium text-foreground">
                  <Building2 className="h-3.5 w-3.5 text-primary" />
                  {t('hr.quickActions.departmentsCount')} <strong className="font-semibold">{stats.departmentsCount}</strong>
                </span>
              )}
              {stats.positionsCount != null && (
                <span className="flex items-center gap-1.5 bg-muted/60 px-2.5 py-1 rounded-lg font-medium text-foreground">
                  <BriefcaseBusiness className="h-3.5 w-3.5 text-primary" />
                  {t('hr.quickActions.positionsCount')} <strong className="font-semibold">{stats.positionsCount}</strong>
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right: Action Buttons Group */}
        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          {/* Main Primary Action Button */}
          {canCreateEmployee && (
            <Button
              size="sm"
              className="gap-2 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 shadow-2xs font-semibold min-h-[44px] sm:min-h-[36px] w-full sm:w-auto justify-center"
              onClick={() => navigate('/hr/employees?action=new')}
            >
              <UserPlus className="h-4 w-4" />
              {t('hr.quickActions.addEmployee')}
            </Button>
          )}

          {/* Create Department */}
          <Button
            size="sm"
            variant="outline"
            className="gap-2 rounded-xl border-muted hover:border-primary/40 min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none justify-center"
            onClick={() => navigate('/hr/departments?action=new')}
          >
            <Building2 className="h-4 w-4 text-primary" />
            {t('hr.quickActions.newDepartment')}
          </Button>

          {/* Quick Dropdown with More Actions */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className="gap-1.5 rounded-xl border border-muted min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none justify-center">
                <PlusCircle className="h-4 w-4 text-muted-foreground" />
                <span>{t('hr.quickActions.more')}</span>
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56 rounded-2xl p-2">
              <DropdownMenuLabel className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('hr.quickActions.createGroup')}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="gap-2.5 cursor-pointer rounded-xl min-h-[44px] sm:min-h-[36px]"
                onClick={() => navigate('/hr/positions')}
              >
                <Briefcase className="h-4 w-4 text-primary" />
                <span>{t('hr.quickActions.newPosition')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                className="gap-2.5 cursor-pointer rounded-xl min-h-[44px] sm:min-h-[36px]"
                onClick={() => navigate('/hr/recruitment')}
              >
                <FileCheck className="h-4 w-4 text-emerald-600" />
                <span>{t('hr.quickActions.openVacancy')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                className="gap-2.5 cursor-pointer rounded-xl min-h-[44px] sm:min-h-[36px]"
                onClick={() => navigate('/hr/recruitment?tab=candidates')}
              >
                <UserPlus className="h-4 w-4 text-purple-600" />
                <span>{t('hr.quickActions.draftOffer')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
};
