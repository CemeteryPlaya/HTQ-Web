/**
 * Непрочитанные сообщения в общей шапке — две независимые части.
 *
 *   • `MessengerNotifier` — ничего не рисует: держит подписку на сокет и
 *     показывает уведомление рабочего стола, когда сообщение приходит, пока
 *     человек в другом разделе. Монтируется один раз на шапку.
 *   • `MessengerBadge` — число непрочитанных рядом с пунктом «Чаты». Отдельной
 *     кнопки-значка мессенджера в шапке нет: она вела туда же, куда пункт.
 *
 * Обе читают один кэш `['messenger-unread-total']` (`GET /messages/unread-count`
 * — та же математика, что у списка чатов, просуммированная на сервере), так что
 * запрос уходит один. Его перечитывают события сокета `message_new` /
 * `message_read`; медленный интервал — лишь страховка от пропущенных событий.
 *
 * Уведомления намеренно осторожные: разрешение не спрашивается при загрузке
 * (браузеры за это штрафуют) — его просит шапка по клику на пункт «Чаты». На
 * странице мессенджера ничего не показывается — сообщение и так на экране.
 * Клик по уведомлению фокусирует окно и открывает чат
 * (`/messenger?room=<id>`, см. roomDeepLink.ts).
 */
import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';

import { messengerApi } from './api/messengerApi';
import { getMessengerSocket } from './api/socket';
import { messengerRoomPath } from './roomDeepLink';
import { getAccessToken } from '@/lib/auth/profileStorage';
import { showDesktopNotification } from '@/lib/notifications/desktop';
import { useTranslation } from 'react-i18next';

const UNREAD_KEY = ['messenger-unread-total'];

function useUnreadTotal(): number {
    const { data } = useQuery({
        queryKey: UNREAD_KEY,
        queryFn: messengerApi.getUnreadCount,
        enabled: Boolean(getAccessToken()),
        refetchInterval: 120_000,
        retry: false,
    });
    return data?.total ?? 0;
}

export const MessengerNotifier = () => {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const location = useLocation();
    const navigate = useNavigate();
    const onMessengerPage = location.pathname.startsWith('/messenger');
    const notifiedRef = useRef<Set<string>>(new Set());

    // Счётчик держим и здесь: пункт «Чаты» может лежать в закрытом меню «Ещё»,
    // а перечитывать кэш по событиям сокета надо всегда.
    useUnreadTotal();

    useEffect(() => {
        if (!getAccessToken()) return;
        const socket = getMessengerSocket();

        const refresh = () =>
            queryClient.invalidateQueries({ queryKey: UNREAD_KEY });

        const onNew = (payload: { room_id: number; message?: Record<string, unknown> }) => {
            refresh();
            if (onMessengerPage) return;

            // The socket fans a message out to both the room channel and each
            // participant's personal channel, so the same id can arrive twice.
            const msg = payload.message ?? {};
            const id = String(msg.id ?? '');
            if (id && notifiedRef.current.has(id)) return;
            if (id) notifiedRef.current.add(id);

            const sender = msg.sender as { full_name?: string; username?: string } | null | undefined;
            let body = '';
            try {
                body = JSON.parse(String(msg.content ?? '{}')).text || '';
            } catch {
                body = '';
            }
            // Общая обёртка, а не голый конструктор: она знает про платформы,
            // где `new Notification()` бросает исключение. `tag` тот же, что у
            // NotificationToasts: одно сообщение приходит и сокетом, и опросом
            // уведомлений, и без общего ключа система показала бы два.
            showDesktopNotification({
                title: sender?.full_name || sender?.username || t('messenger.newMessage'),
                body: body || t('messenger.attachment'),
                tag: `messenger-room-${payload.room_id}`,
                // Клик — в этот чат (H-16). Фокус окна делает обёртка.
                onClick: () => navigate(messengerRoomPath(payload.room_id)),
            });
        };

        socket.on('message_new', onNew);
        socket.on('message_read', refresh);
        return () => {
            socket.off('message_new', onNew);
            socket.off('message_read', refresh);
        };
    }, [queryClient, onMessengerPage, t, navigate]);

    return null;
};

/** Число непрочитанных рядом с пунктом «Чаты»; нет непрочитанных — ничего. */
export const MessengerBadge = () => {
    const { t } = useTranslation();
    const total = useUnreadTotal();
    if (!getAccessToken() || total <= 0) return null;
    return (
        <span
            className="ml-1.5 inline-flex min-w-[18px] h-[18px] px-1 items-center justify-center rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold tabular-nums align-middle"
            title={t('messenger.unreadCount', { total })}
        >
            {total > 99 ? '99+' : total}
        </span>
    );
};
