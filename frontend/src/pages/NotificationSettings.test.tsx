import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import NotificationSettings from './NotificationSettings';

const savePrefs = vi.fn();
const unlinkTelegram = vi.fn();
const prefs = vi.hoisted(() => ({
  value: {
    bell: true,
    email: false,
    telegram: false,
    telegram_linked: false,
    telegram_available: true,
    telegram_groups: [
      { key: 'tasks', label: 'Задачи и доски', enabled: true },
      { key: 'digest', label: 'Утренняя сводка', enabled: false },
    ],
  },
}));
vi.mock('@/api/notifications', () => ({
  notificationsApi: {
    prefs: () => Promise.resolve({ data: prefs.value }),
    savePrefs: (body: unknown) => savePrefs(body),
    linkTelegram: vi.fn(),
    unlinkTelegram: () => unlinkTelegram(),
  },
}));

const initialPrefs = prefs.value;

describe('NotificationSettings', () => {
  // Тест меняет prefs.value как хочет: исходное — после каждого, даже упавшего.
  afterEach(() => {
    prefs.value = initialPrefs;
  });

  it('колокольчик выключить нельзя', async () => {
    renderWithProviders(<NotificationSettings />);
    const bell = await screen.findByRole('switch', { name: /колокольчик/i });
    expect(bell).toBeDisabled();
  });

  it('сохраняет переключение канала', async () => {
    savePrefs.mockResolvedValue({ data: { bell: true, email: true, telegram: false, telegram_linked: false } });
    renderWithProviders(<NotificationSettings />);
    await userEvent.click(await screen.findByRole('switch', { name: /e-mail/i }));
    expect(savePrefs).toHaveBeenCalledWith({ email: true });
  });

  it('без настроенного бота кнопки подключения нет', async () => {
    prefs.value = { ...prefs.value, telegram_available: false };
    renderWithProviders(<NotificationSettings />);
    expect(await screen.findByText(/бот портала пока не настроен/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /подключить telegram/i })).toBeNull();
  });

  it('Telegram без привязанного чата включить нельзя — сначала подключить', async () => {
    renderWithProviders(<NotificationSettings />);
    expect(await screen.findByRole('switch', { name: /telegram/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /подключить telegram/i })).toBeInTheDocument();
  });

  it('показывает разделы, когда Telegram включён', async () => {
    prefs.value = { ...prefs.value, telegram: true, telegram_linked: true };
    renderWithProviders(<NotificationSettings />);
    expect(await screen.findByRole('switch', { name: 'Задачи и доски' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Утренняя сводка' })).toBeInTheDocument();
  });

  it('раздел переключается частично', async () => {
    prefs.value = { ...prefs.value, telegram: true, telegram_linked: true };
    savePrefs.mockResolvedValue({ data: prefs.value });
    renderWithProviders(<NotificationSettings />);
    await userEvent.click(await screen.findByRole('switch', { name: 'Задачи и доски' }));
    expect(savePrefs).toHaveBeenCalledWith({ telegram_groups: { tasks: false } });
  });

  it('ответ без списка разделов не роняет страницу', async () => {
    const { telegram_groups: _omit, ...rest } = { ...prefs.value, telegram: true, telegram_linked: true };
    prefs.value = rest as typeof prefs.value;
    renderWithProviders(<NotificationSettings />);
    expect(await screen.findByText('Разделы в Telegram')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Задачи и доски' })).toBeNull();
  });

  it('без включённого Telegram разделов нет', async () => {
    renderWithProviders(<NotificationSettings />);
    await screen.findByRole('switch', { name: /e-mail/i });
    expect(screen.queryByRole('switch', { name: 'Задачи и доски' })).toBeNull();
  });

  it('отключение Telegram', async () => {
    prefs.value = { ...prefs.value, telegram_linked: true };
    unlinkTelegram.mockResolvedValue({ data: { ...prefs.value, telegram: false, telegram_linked: false } });
    renderWithProviders(<NotificationSettings />);
    expect(await screen.findByText('Подключён')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Отключить' }));
    expect(unlinkTelegram).toHaveBeenCalled();
  });
});
