/**
 * Колокольчик (M-40, H-15): у кнопки есть имя с числом непрочитанных, число
 * видно на значке, коды задач переведены, хвост списка не теряется — есть
 * ссылка «показать все» на историю.
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';
import type { Notification } from '@/types/tasks';

const fetchNotifications = vi.hoisted(() => vi.fn());

vi.mock('@/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/tasks')>()),
  fetchNotifications,
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));
vi.mock('@/lib/notifications/desktop', () => ({ requestDesktopPermission: vi.fn() }));
vi.mock('@/components/sound/SoundSettingsModal', () => ({ SoundSettingsModal: () => null }));

import { NotificationsViewer } from '../NotificationsViewer';

const make = (i: number, extra: Partial<Notification> = {}): Notification => ({
  id: `n-${i}`,
  recipient: 1,
  actor: 2,
  actor_name: 'Аскар Тулегенов',
  verb: `status_changed:TASK-${i}`,
  task: i,
  task_key: `TASK-${i}`,
  target_type: 'task',
  target_id: String(i),
  is_read: false,
  read_at: null,
  created_at: '2026-11-20T09:00:00Z',
  ...extra,
} as Notification);

describe('NotificationsViewer', () => {
  beforeEach(() => {
    fetchNotifications.mockReset();
  });

  it('у кнопки — имя с числом непрочитанных, на значке — число', async () => {
    fetchNotifications.mockResolvedValue([make(1), make(2), make(3, { is_read: true })]);
    renderWithProviders(<NotificationsViewer />);

    expect(await screen.findByRole('button', { name: 'Уведомления, непрочитанных: 2' })).toBeInTheDocument();
    expect(screen.getByTestId('notifications-unread-badge')).toHaveTextContent('2');
  });

  it('без непрочитанных — просто «Уведомления» и без значка', async () => {
    fetchNotifications.mockResolvedValue([make(1, { is_read: true })]);
    renderWithProviders(<NotificationsViewer />);

    expect(await screen.findByRole('button', { name: 'Уведомления' })).toBeInTheDocument();
    expect(screen.queryByTestId('notifications-unread-badge')).not.toBeInTheDocument();
  });

  it('коды задач в списке — человеческим текстом', async () => {
    fetchNotifications.mockResolvedValue([make(47), make(36, { verb: 'task_transferred:TASK-36' })]);
    renderWithProviders(<NotificationsViewer />);

    await userEvent.click(await screen.findByRole('button', { name: /Уведомления, непрочитанных: 2/ }));

    expect(await screen.findByText('изменил(а) статус задачи TASK-47')).toBeInTheDocument();
    expect(screen.getByText('передал(а) задачу TASK-36 в ваш отдел')).toBeInTheDocument();
    expect(screen.queryByText(/status_changed:/)).not.toBeInTheDocument();
  });

  it('длинная лента — ссылка «показать все» на историю', async () => {
    fetchNotifications.mockResolvedValue(Array.from({ length: 25 }, (_, i) => make(i + 1)));
    renderWithProviders(<NotificationsViewer />);

    await userEvent.click(await screen.findByRole('button', { name: /Уведомления, непрочитанных: 25/ }));

    const showAll = await screen.findByTestId('notifications-show-all');
    expect(showAll).toHaveAttribute('href', '/notifications');
    expect(showAll).toHaveTextContent('Показаны последние 20 из 25 — показать все');
  });
});
