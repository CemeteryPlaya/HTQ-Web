import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { accessApi } from '@/api/access';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { PositionRoleInput, PositionScopeKind, Role } from '@/types/access';
import { reportApiError } from '@/lib/apiError';

/**
 * Роли должности — штатный путь выдачи прав (§4.3 спеки стадии 2).
 *
 * Права получает должность, а не человек: одинаковый набор, выданный десяти
 * должностям, правится в одном месте. Личные назначения существуют, но живут
 * на карточке учётной записи и помечены исключением — здесь их нет намеренно,
 * они ключуются на пользователе, а у должности пользователей много.
 *
 * Набор заменяется ЦЕЛИКОМ одним запросом: серия «добавить/убрать» прошла бы
 * через состояния, которых администратор не выбирал, и обрыв посередине
 * оставил бы должность с половиной ролей.
 *
 * У каждой роли — своя область: «вся компания» или «свой отдел» (отдел
 * текущего держателя должности). Область уходит вместе с набором и
 * показывается здесь же: раньше её не было ни в окне, ни в запросе, и
 * «Сохранить» без правок расширяло «свой отдел» до всей компании (H-12).
 */

/** Область новой роли — то же умолчание, что у сервера (`ScopeKind.COMPANY`). */
const DEFAULT_SCOPE: PositionScopeKind = 'company';

export interface PositionRolesDialogProps {
  positionId: number | null;
  positionTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Правка доступна не всем: у гейта на бэкенде свои правила. */
  canEdit?: boolean;
  /**
   * Должность помечена обслуживающей дочерние компании (`apps.hr`,
   * `serves_subsidiaries`) — роль, добавленная здесь, подействует и там.
   * Защита от отложенного сценария: роль добавляют через полгода, и
   * предупреждение обязано появиться в тот самый момент, а не только в
   * карточке должности, где решение принималось.
   */
  servesSubsidiaries?: boolean;
}

export function PositionRolesDialog({
  positionId,
  positionTitle,
  open,
  onOpenChange,
  canEdit = true,
  servesSubsidiaries = false,
}: PositionRolesDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<PositionRoleInput[] | null>(null);

  const enabled = open && positionId !== null;

  const rolesQuery = useQuery({
    queryKey: ['access', 'roles'],
    queryFn: async () => (await accessApi.listRoles()).data,
    enabled: open,
  });

  const currentQuery = useQuery({
    queryKey: ['access', 'positions', positionId, 'roles'],
    queryFn: async () => (await accessApi.getPositionRoles(positionId as number)).data,
    enabled,
  });

  useEffect(() => {
    if (currentQuery.data) {
      setSelected(currentQuery.data.map((item) => ({
        role_id: item.role_id,
        scope_kind: item.scope_kind ?? DEFAULT_SCOPE,
      })));
    }
  }, [currentQuery.data]);

  // Закрытие сбрасывает черновик: иначе следующая должность откроется с
  // набором предыдущей, и разница заметна далеко не сразу.
  useEffect(() => {
    if (!open) setSelected(null);
  }, [open]);

  const saveMutation = useMutation({
    mutationFn: () => accessApi.putPositionRoles(positionId as number, selected ?? []),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['access', 'positions', positionId, 'roles'],
      });
      toast.success(t('access.positionRoles.saved', 'Роли должности сохранены'));
      onOpenChange(false);
    },
    onError: (err) => reportApiError(
      err, t('access.positionRoles.saveFailed', 'Не удалось сохранить роли')),
  });

  const roles: Role[] = rolesQuery.data ?? [];
  const isLoading = rolesQuery.isLoading || currentQuery.isLoading;

  const toggle = (roleId: number, checked: boolean) => {
    setSelected((prev) => {
      const base = (prev ?? []).filter((item) => item.role_id !== roleId);
      return checked ? [...base, { role_id: roleId, scope_kind: DEFAULT_SCOPE }] : base;
    });
  };

  const setScope = (roleId: number, scope: PositionScopeKind) => {
    setSelected((prev) => (prev ?? []).map((item) => (
      item.role_id === roleId ? { ...item, scope_kind: scope } : item
    )));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t('access.positionRoles.title', 'Роли должности')}: {positionTitle}
          </DialogTitle>
          <DialogDescription>
            {t(
              'access.positionRoles.hint',
              'Права получают все сотрудники этой должности. Роли общие для всех компаний, '
              + 'а набор действует только в текущей.',
            )}{' '}
            {t(
              'access.positionRoles.scopeHint',
              'Область «свой отдел» — отдел сотрудника, который занимает должность.',
            )}
          </DialogDescription>
        </DialogHeader>

        {servesSubsidiaries && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {t(
              'access.positionRoles.servesSubsidiariesWarning',
              'Эта должность обслуживает дочерние компании — добавленная роль начнёт '
              + 'действовать и в них.',
            )}
          </p>
        )}

        {isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('common.loading', 'Загрузка…')}
          </div>
        ) : (
          <ul className="space-y-2">
            {roles.map((role) => {
              const entry = (selected ?? []).find((item) => item.role_id === role.id);
              const checked = entry !== undefined;
              return (
                <li key={role.id} className="flex items-start gap-3 rounded-md border p-2">
                  <Checkbox
                    id={`role-${role.id}`}
                    checked={checked}
                    disabled={!canEdit}
                    onCheckedChange={(value) => toggle(role.id, value === true)}
                  />
                  <label htmlFor={`role-${role.id}`} className="min-w-0 flex-1 cursor-pointer">
                    <span className="block truncate text-sm font-medium">{role.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {role.code}
                      {/* Именная роль другой компании: суперпользователь видит её
                          здесь наравне с общими (спека R2), метка не даёт принять
                          её за общую и получить 422 при сохранении. */}
                      {role.company_slug && (
                        <>
                          {' · '}
                          {t('access.companyBadge', {
                            company: role.company_slug,
                            defaultValue: 'Компания: {{company}}',
                          })}
                        </>
                      )}
                    </span>
                  </label>
                  {entry && (
                    <select
                      className="h-8 shrink-0 rounded-md border bg-background px-2 text-xs"
                      aria-label={`${t('access.positionRoles.scope', 'Область')}: ${role.title}`}
                      value={entry.scope_kind}
                      disabled={!canEdit}
                      onChange={(event) => setScope(role.id, event.target.value as PositionScopeKind)}
                    >
                      <option value="company">
                        {t('access.positionRoles.scopeCompany', 'вся компания')}
                      </option>
                      <option value="department">
                        {t('access.positionRoles.scopeDepartment', 'свой отдел')}
                      </option>
                    </select>
                  )}
                </li>
              );
            })}
            {roles.length === 0 && (
              <li className="py-6 text-center text-sm text-muted-foreground">
                {t('access.positionRoles.noRoles', 'В каталоге пока нет ролей')}
              </li>
            )}
          </ul>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel', 'Отмена')}
          </Button>
          {canEdit && (
            <Button
              onClick={() => saveMutation.mutate()}
              disabled={selected === null || saveMutation.isPending}
            >
              {t('access.positionRoles.save', 'Сохранить')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default PositionRolesDialog;
