/**
 * Роли должности (§4.3) и личные назначения (§4.4).
 *
 * Главное свойство обоих окон — набор уходит ЦЕЛИКОМ одним запросом. Серия
 * «добавить/убрать» прошла бы через состояния, которых администратор не
 * выбирал, а обрыв посередине оставил бы половину набора; на поверхности прав
 * это означает «часть людей осталась без доступа» без единой ошибки на экране.
 *
 * Второе — личные назначения обязаны выглядеть исключением. Как только они
 * начнут смотреться вторым равноправным способом раздать права, права
 * перестанут следовать за должностью, и замена человека будет означать ручную
 * перевыдачу.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { PositionRole, PositionRoleInput, Role, RoleAssignment } from '@/types/access';

import { PositionRolesDialog } from './PositionRolesDialog';
import { UserAssignmentsDialog } from './UserAssignmentsDialog';

const listRoles = vi.fn();
const getPositionRoles = vi.fn();
const putPositionRoles = vi.fn();
const getAssignments = vi.fn();
const putAssignments = vi.fn();

vi.mock('@/api/access', () => ({
  accessApi: {
    listRoles: () => listRoles(),
    getPositionRoles: (id: number) => getPositionRoles(id),
    putPositionRoles: (id: number, roles: PositionRoleInput[]) => putPositionRoles(id, roles),
    getAssignments: (id: number) => getAssignments(id),
    putAssignments: (id: number, items: RoleAssignment[]) => putAssignments(id, items),
  },
}));

vi.mock('@/api/client', () => ({
  default: { get: vi.fn().mockResolvedValue({ data: [{ id: 3, name: 'ИТ' }] }) },
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const ROLES: Role[] = [
  { id: 12, code: 'hr-admin', title: 'Администратор кадров', is_system: false },
  { id: 7, code: 'tasks-read', title: 'Чтение задач', is_system: false },
];

const CURRENT: PositionRole[] = [
  { role_id: 12, code: 'hr-admin', title: 'Администратор кадров', scope_kind: 'department' },
];

beforeEach(() => {
  vi.clearAllMocks();
  listRoles.mockResolvedValue({ data: ROLES });
  getPositionRoles.mockResolvedValue({ data: CURRENT });
  putPositionRoles.mockResolvedValue({ data: [] });
  getAssignments.mockResolvedValue({ data: [] });
  putAssignments.mockResolvedValue({ data: [] });
});

describe('PositionRolesDialog', () => {
  const open = () =>
    renderWithProviders(
      <PositionRolesDialog
        positionId={5}
        positionTitle="Инженер"
        open
        onOpenChange={vi.fn()}
      />,
    );

  it('отмечает уже выданные роли', async () => {
    open();
    expect(await screen.findByRole('checkbox', { name: /Администратор кадров/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Чтение задач/ })).not.toBeChecked();
  });

  it('набор уходит одним запросом целиком, а не серией добавлений', async () => {
    open();
    await userEvent.click(await screen.findByRole('checkbox', { name: /Чтение задач/ }));
    await userEvent.click(screen.getByRole('button', { name: /Сохранить/i }));

    await waitFor(() => expect(putPositionRoles).toHaveBeenCalledTimes(1));
    // Новая роль — с областью по умолчанию, у выданной область сохраняется.
    expect(putPositionRoles).toHaveBeenCalledWith(5, [
      { role_id: 12, scope_kind: 'department' },
      { role_id: 7, scope_kind: 'company' },
    ]);
  });

  /** H-12: «Сохранить» без правок не расширяет «свой отдел» до компании. */
  it('показывает область выданной роли и сохраняет её без изменений', async () => {
    open();
    const scope = await screen.findByLabelText('Область: Администратор кадров');
    expect(scope).toHaveValue('department');
    // У невыбранной роли выбора области нет.
    expect(screen.queryByLabelText('Область: Чтение задач')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Сохранить/i }));
    await waitFor(() => expect(putPositionRoles).toHaveBeenCalledWith(5, [
      { role_id: 12, scope_kind: 'department' },
    ]));
  });

  it('область роли меняется в окне и уходит в запросе', async () => {
    open();
    await userEvent.selectOptions(
      await screen.findByLabelText('Область: Администратор кадров'), 'company');
    await userEvent.click(screen.getByRole('button', { name: /Сохранить/i }));
    await waitFor(() => expect(putPositionRoles).toHaveBeenCalledWith(5, [
      { role_id: 12, scope_kind: 'company' },
    ]));
  });

  it('снятая роль исчезает из набора', async () => {
    open();
    await userEvent.click(await screen.findByRole('checkbox', { name: /Администратор кадров/ }));
    await userEvent.click(screen.getByRole('button', { name: /Сохранить/i }));

    await waitFor(() => expect(putPositionRoles).toHaveBeenCalledWith(5, []));
  });

  it('без права правки кнопка сохранения не показывается', async () => {
    renderWithProviders(
      <PositionRolesDialog
        positionId={5}
        positionTitle="Инженер"
        open
        onOpenChange={vi.fn()}
        canEdit={false}
      />,
    );

    await screen.findByRole('checkbox', { name: /Администратор кадров/ });
    expect(screen.queryByRole('button', { name: /^Сохранить$/i })).not.toBeInTheDocument();
  });
});

describe('UserAssignmentsDialog', () => {
  const open = () =>
    renderWithProviders(
      <UserAssignmentsDialog userId={42} userLabel="ivanov" open onOpenChange={vi.fn()} />,
    );

  it('помечает личные назначения исключением', async () => {
    open();
    expect(await screen.findByText(/Это исключение, а не штатный путь/i)).toBeInTheDocument();
  });

  it('пустой список объясняет, откуда тогда берутся права', async () => {
    open();
    expect(await screen.findByText(/права идут от должности/i)).toBeInTheDocument();
  });

  it('назначение без выбора отдела уходит с областью «вся компания» и scope_id: null', async () => {
    open();
    // Дожидаемся именно ОПЦИИ: селект появляется сразу, а роли приезжают
    // запросом, и выбор до их загрузки падал бы на пустом списке.
    await screen.findByRole('option', { name: 'Администратор кадров' });
    await userEvent.selectOptions(screen.getByLabelText(/Добавить роль/i), '12');
    await userEvent.click(screen.getByRole('button', { name: /^Добавить$/i }));
    await userEvent.click(screen.getByRole('button', { name: /^Сохранить$/i }));

    await waitFor(() => expect(putAssignments).toHaveBeenCalledTimes(1));
    expect(putAssignments).toHaveBeenCalledWith(42, [
      { role_id: 12, scope_kind: 'company', scope_id: null },
    ]);
  });

  it('выбор отдела даёт область department с его идентификатором', async () => {
    open();
    await screen.findByRole('option', { name: 'Чтение задач' });
    await userEvent.selectOptions(screen.getByLabelText(/Добавить роль/i), '7');
    await screen.findByRole('option', { name: 'ИТ' });
    await userEvent.selectOptions(screen.getByLabelText(/Область/i), '3');
    await userEvent.click(screen.getByRole('button', { name: /^Добавить$/i }));
    await userEvent.click(screen.getByRole('button', { name: /^Сохранить$/i }));

    await waitFor(() => expect(putAssignments).toHaveBeenCalledWith(42, [
      { role_id: 7, scope_kind: 'department', scope_id: 3 },
    ]));
  });

  /**
   * Именная роль другой компании (спека R2) видна суперпользователю в
   * каталоге наравне с общими. Без метки её не отличить от общей — и выбор
   * заканчивается 422 при сохранении. Метка та же, что в RoleCatalog и
   * PositionRolesDialog.
   */
  it('помечает компанией именную роль — и в выборе, и в списке назначений', async () => {
    listRoles.mockResolvedValue({
      data: [...ROLES, { id: 30, code: 'hr-custom-acme-1', title: 'Кадровик Acme', is_system: false,
        company_slug: 'acme' }],
    });
    getAssignments.mockResolvedValue({ data: [{ role_id: 30, scope_kind: 'company', scope_id: null }] });
    open();

    expect(await screen.findByRole('option', { name: 'Кадровик Acme · Компания: acme' })).toBeInTheDocument();
    // Общая роль метку не получает.
    expect(screen.getByRole('option', { name: 'Администратор кадров' })).toBeInTheDocument();
    // Уже выданное назначение тоже помечено.
    expect(await screen.findByText(/вся компания · Компания: acme/)).toBeInTheDocument();
  });

  it('объектной области в выборе нет: фильтра по ней стадия не делает', async () => {
    open();
    const scope = await screen.findByLabelText(/Область/i);
    expect(scope).not.toHaveTextContent(/объект/i);
  });
});
