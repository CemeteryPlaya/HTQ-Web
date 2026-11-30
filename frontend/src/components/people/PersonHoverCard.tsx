/**
 * Карточка человека при наведении на аватар (ревью 30.11, п.10; спека волны 1
 * §2.5 п.7–12а): аватар, ФИО, должность, отдел, почта и «Написать».
 *
 * Два компонента НАМЕРЕННО. Внешний `PersonHoverCard` держит только своё
 * `open` — закрытый триггер не требует ни `QueryClientProvider`, ни роутера, и
 * на таблицу в 500 строк не заводятся тысячи наблюдателей react-query. Всё,
 * что ходит в данные, профиль, права и роутер, живёт во внутреннем
 * `PersonCardBody`: Radix монтирует содержимое hover-card только открытым, так
 * что данные грузятся ровно тогда, когда карточку показывают.
 *
 * Содержимое — в портале (`components/ui/hover-card.tsx`): оно не DOM-потомок
 * строки таблицы, ручки перетаскивания доски или окна задачи, и сенсор dnd,
 * ищущий ручку по DOM, нажатие внутри карточки перетаскиванием не считает. Но
 * события React идут по дереву компонентов, поэтому всплытие `onClick`,
 * `onPointerDown`, `onMouseDown`, `onKeyDown` останавливается на самом
 * `HoverCardContent` — не на обёртке внутри: обработчик пропсом Radix зовёт
 * первым, а следом свой (он держит карточку открытой при выделении текста).
 * `preventDefault` не зовётся — он отключил бы обработчик Radix и переход
 * по `mailto:`.
 *
 * Останавливается ТОЛЬКО всплытие по дереву React (`stopInReactTree`), а не
 * `event.stopPropagation()`: синтетический `stopPropagation` гасит и нативное
 * событие на контейнере портала (`body`), и до `document` оно не доходит. А
 * там слушает «нажатие снаружи» каждый слой Radix: окно задачи помечает
 * нажатие в своём дереве на захвате и снимает метку слушателем на `document`.
 * Без него метка залипала, и первое настоящее нажатие снаружи окна после
 * клика по карточке окно не закрывало.
 */
import { useEffect, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { cardKeys, peopleApi } from '@/features/tasks/board/card/api';
import { messengerApi } from '@/features/messenger/api/messengerApi';
import { messengerRoomPath } from '@/features/messenger/roomDeepLink';
import { useActiveProfile } from '@/hooks/useActiveProfile';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';

export interface PersonHoverCardProps {
  userId: number;
  /** Имя, известное месту вызова: видно, пока данные грузятся, и у ушедшего. */
  name?: string | null;
  /** Карточка не открывается (и открытая закрывается) — на время перетаскивания. */
  disabled?: boolean;
  children: ReactNode;
}

/**
 * То же, что React делает в `stopPropagation()` (react-dom 19: признак
 * `isPropagationStopped`, по которому цикл обработчиков обрывается на
 * следующем предке), но без нативного `stopPropagation()`: событие доходит до
 * слушателей на `document`. Сторож — `PersonHoverCard.test.tsx`: родитель не
 * получает событий, а нажатие снаружи после клика по карточке окно закрывает.
 */
const stopInReactTree = (event: SyntheticEvent) => {
  event.isPropagationStopped = () => true;
};

export function PersonHoverCard({ userId, name, disabled = false, children }: PersonHoverCardProps) {
  const [open, setOpen] = useState(false);

  // Начало перетаскивания закрывает открытую карточку: её якорь двигается
  // через `transform`, и floating-ui позицию не обновил бы.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  // Таймер openDelay Radix, заведённый наведением ДО перетаскивания, зовёт
  // `onOpenChange(true)` уже во время него: такое «да» не запоминается, иначе
  // после отпускания карточка открылась бы сама, без нового наведения.
  const handleOpenChange = (next: boolean) => setOpen(next && !disabled);

  return (
    <HoverCard open={open && !disabled} onOpenChange={handleOpenChange} openDelay={300}>
      <HoverCardTrigger asChild>
        <span className="inline-flex">{children}</span>
      </HoverCardTrigger>
      <HoverCardContent
        className="w-72"
        onClick={stopInReactTree}
        onPointerDown={stopInReactTree}
        onMouseDown={stopInReactTree}
        onKeyDown={stopInReactTree}
      >
        <PersonCardBody userId={userId} name={name ?? null} />
      </HoverCardContent>
    </HoverCard>
  );
}

function PersonCardBody({ userId, name }: { userId: number; name: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { activeProfile } = useActiveProfile();
  const permissions = usePermissions();
  const card = useQuery({
    queryKey: cardKeys.personCard(userId),
    queryFn: () => peopleApi.card(userId),
    staleTime: 5 * 60_000,
  });
  const write = useMutation({
    mutationFn: () => messengerApi.createRoom({ room_type: 'direct', participant_ids: [userId] }),
    onSuccess: (room) => navigate(messengerRoomPath(room.id)),
    onError: (error) => reportApiError(error, t('common.personCard.writeFailed', 'Не удалось открыть чат')),
  });

  const person = card.data ?? null;
  const fullName = person?.full_name || name || `#${userId}`;
  const isSelf = activeProfile?.id != null && Number(activeProfile.id) === userId;
  const canWrite = person !== null && !isSelf && permissions.atLeast('messenger', 'write');

  return (
    <div className="flex gap-3">
      <UserAvatar url={person?.avatar_url ?? null} name={fullName} size={48} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="break-words text-sm font-semibold">{fullName}</p>
        {person?.position && <p className="break-words text-xs text-muted-foreground">{person.position}</p>}
        {person?.department && <p className="break-words text-xs text-muted-foreground">{person.department}</p>}
        {person?.email && (
          <a href={`mailto:${person.email}`} className="block truncate text-xs text-primary hover:underline">
            {person.email}
          </a>
        )}
        {canWrite && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-2"
            disabled={write.isPending}
            onClick={() => write.mutate()}
          >
            <MessageSquare className="mr-1.5 h-3.5 w-3.5" />
            {t('common.personCard.write', 'Написать')}
          </Button>
        )}
      </div>
    </div>
  );
}
