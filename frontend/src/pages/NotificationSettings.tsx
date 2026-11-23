/**
 * NotificationSettings — каналы уведомлений пользователя (/settings/notifications).
 *
 * Колокольчик, e-mail, Telegram (ТЗ §22, центр уведомлений `apps.notifications`).
 * Колокольчик — лента всех уведомлений портала, выключить его нельзя
 * (сервер отвечает 422 `E-NTF-01`). Telegram включается только
 * после привязки чата (422 `E-NTF-02`) — иначе доставки молча пропускались бы;
 * при включённом Telegram пользователь выбирает разделы, о которых писать боту.
 */
import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Bell, Mail, Send } from 'lucide-react';

import {
  notificationsApi,
  type NotificationPrefs,
  type NotificationPrefsPatch,
} from '@/api/notifications';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
import { BackToProfile } from '@/components/BackToProfile';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { reportApiError } from '@/lib/apiError';

type Channel = 'bell' | 'email' | 'telegram';

const QUERY_KEY = ['notifications', 'prefs'];

export default function NotificationSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const { data: prefs, isLoading } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => (await notificationsApi.prefs()).data,
    refetchOnWindowFocus: true,
  });

  const save = useMutation({
    mutationFn: async (body: NotificationPrefsPatch) => (await notificationsApi.savePrefs(body)).data,
    onSuccess: (next: NotificationPrefs) => queryClient.setQueryData(QUERY_KEY, next),
    onError: (error) => reportApiError(error, t('notifications.settings.saveError', 'Не удалось сохранить настройки')),
  });

  const link = useMutation({
    mutationFn: async () => (await notificationsApi.linkTelegram()).data,
    onSuccess: ({ url }) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    onError: (error) => reportApiError(error, t('notifications.settings.linkError', 'Не удалось получить ссылку на бота')),
  });

  const unlink = useMutation({
    mutationFn: async () => (await notificationsApi.unlinkTelegram()).data,
    onSuccess: (next: NotificationPrefs) => queryClient.setQueryData(QUERY_KEY, next),
    onError: (error) => reportApiError(error, t('notifications.settings.unlinkError', 'Не удалось отключить Telegram')),
  });

  const rows: { key: Channel; icon: React.ElementType; label: string; hint: string }[] = [
    {
      key: 'bell',
      icon: Bell,
      label: t('notifications.settings.bell', 'Колокольчик'),
      hint: t('notifications.settings.bellHint', 'Лента всех уведомлений портала в шапке. Всегда включён'),
    },
    {
      key: 'email',
      icon: Mail,
      label: t('notifications.settings.email', 'E-mail'),
      hint: t('notifications.settings.emailHint', 'Письмо на рабочую почту'),
    },
    {
      key: 'telegram',
      icon: Send,
      label: t('notifications.settings.telegram', 'Telegram'),
      hint: t('notifications.settings.telegramHint', 'Сообщение от бота портала — по выбранным разделам'),
    },
  ];

  const isLocked = (key: Channel): boolean => {
    if (!prefs) return true;
    // Колокольчик обязателен — сервер его выключить не даст.
    if (key === 'bell') return true;
    // Telegram без привязанного чата ничего не доставит.
    return key === 'telegram' && !prefs.telegram_linked && !prefs.telegram;
  };

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <Header />
      <main className="flex-1 container mx-auto py-8 px-4 max-w-2xl">
        <BackToProfile className="mb-4" />
        <h1 className="text-3xl font-bold tracking-tight mb-2">
          {t('notifications.settings.title', 'Настройки уведомлений')}
        </h1>
        <p className="text-muted-foreground mb-6">
          {t('notifications.settings.subtitle', 'Куда ещё, кроме колокольчика, присылать уведомления.')}
        </p>

        {isLoading || !prefs ? (
          <p className="text-muted-foreground">{t('common.loading', 'Загрузка…')}</p>
        ) : (
          <div className="space-y-6">
          <div className="bg-card rounded-2xl border divide-y">
            {rows.map(({ key, icon: Icon, label, hint }) => (
              <div key={key} className="flex items-center justify-between gap-4 p-4">
                <div className="flex items-start gap-3 min-w-0">
                  <Icon className="h-5 w-5 mt-0.5 text-primary shrink-0" />
                  <div className="min-w-0">
                    <div className="font-medium">{label}</div>
                    <div className="text-sm text-muted-foreground">{hint}</div>
                    {key === 'telegram' && prefs.telegram_linked && (
                      <div className="mt-2 flex items-center gap-3">
                        <span className="text-sm text-muted-foreground">
                          {t('notifications.settings.telegramLinked', 'Подключён')}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => unlink.mutate()}
                          disabled={unlink.isPending}
                        >
                          {t('notifications.settings.unlinkTelegram', 'Отключить')}
                        </Button>
                      </div>
                    )}
                    {key === 'telegram' && !prefs.telegram_linked && !prefs.telegram_available && (
                      <div className="text-sm text-muted-foreground mt-1">
                        {t('notifications.settings.telegramUnavailable', 'Telegram-бот портала пока не настроен.')}
                      </div>
                    )}
                    {key === 'telegram' && !prefs.telegram_linked && prefs.telegram_available && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-2"
                        onClick={() => link.mutate()}
                        disabled={link.isPending}
                      >
                        {t('notifications.settings.linkTelegram', 'Подключить Telegram')}
                      </Button>
                    )}
                  </div>
                </div>
                <Switch
                  aria-label={label}
                  checked={prefs[key]}
                  disabled={isLocked(key) || save.isPending}
                  onCheckedChange={(checked) => save.mutate({ [key]: checked })}
                />
              </div>
            ))}
          </div>
          {prefs.telegram && (
            <div className="bg-card rounded-2xl border">
              <div className="p-4 border-b">
                <div className="font-medium">
                  {t('notifications.settings.groupsTitle', 'Разделы в Telegram')}
                </div>
                <div className="text-sm text-muted-foreground">
                  {t('notifications.settings.groupsHint', 'О чём присылать сообщения в Telegram')}
                </div>
              </div>
              <div className="divide-y">
                {(prefs.telegram_groups ?? []).map(({ key, label, enabled }) => {
                  const text = t(`notifications.groups.${key}`, label);
                  return (
                    <div key={key} className="flex items-center justify-between gap-4 p-4">
                      <span>{text}</span>
                      <Switch
                        aria-label={text}
                        checked={enabled}
                        disabled={save.isPending}
                        onCheckedChange={(checked) => save.mutate({ telegram_groups: { [key]: checked } })}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          </div>
        )}
      </main>
      <Footer />
    </div>
  );
}
