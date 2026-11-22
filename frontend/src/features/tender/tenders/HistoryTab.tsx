/**
 * Вкладка «История» карточки тендера (ревью 22.11, M-20; T-28):
 *
 * - «Изменения тендера» — журнал `AuditLog` (`GET tenders/<id>/history`):
 *   публикация, продление, приглашения, вскрытие, выбор, передача, приёмка.
 *   Ручка отвечает 404 тому, кто тендер не видит, — как и сама карточка.
 * - «Активность поставщика на портале» — журнал портала выбранного
 *   приглашения (`invitations/<id>/events`): привязка устройства, черновик,
 *   отправка и отзыв предложения, файлы КП, отказ. IP — из `X-Real-IP`
 *   шлюза (T-23), токенов и секретов в журнале нет.
 *
 * Вкладку видит каждый, кто видит карточку: права — те же, что у неё.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { HistoryTab as JournalTable } from '@/features/bpp/core/HistoryTab';
import { formatDateTime } from '@/features/bpp/format';

import { tenderHistoryPath, tenderKeys, tendersApi, type Invitation, type PortalEvent } from './api';

/** Подписи действий журнала тендера (`audit.record` в `apps/tender/services`). */
const ACTIONS: Record<string, [string, string]> = {
  created: ['tender.history.action.created', 'Создан'],
  updated: ['tender.history.action.updated', 'Изменён'],
  payment_scheme: ['tender.history.action.payment_scheme', 'Задана схема оплаты'],
  published: ['tender.history.action.published', 'Опубликован, ссылки выпущены'],
  extended: ['tender.history.action.extended', 'Срок приёма продлён'],
  cancelled: ['tender.history.action.cancelled', 'Отменён'],
  invited: ['tender.history.action.invited', 'Приглашён участник'],
  invitation_revoked: ['tender.history.action.invitation_revoked', 'Приглашение отозвано'],
  invitation_reissued: ['tender.history.action.invitation_reissued', 'Ссылка перевыпущена'],
  device_reset: ['tender.history.action.device_reset', 'Сброшена привязка устройства'],
  opened: ['tender.history.action.opened', 'Предложения вскрыты'],
  failed: ['tender.history.action.failed', 'Тендер не состоялся'],
  award_saved: ['tender.history.action.award_saved', 'Сохранён выбор победителя'],
  handover: ['tender.history.action.handover', 'Документы переданы в БЗО'],
  remainder_closed: ['tender.history.action.remainder_closed', 'Остаток заявки закрыт'],
  receipt_added: ['tender.history.action.receipt_added', 'Отмечена приёмка'],
  receipt_originals: ['tender.history.action.receipt_originals', 'Отмечена передача оригиналов'],
  receipt_cancelled: ['tender.history.action.receipt_cancelled', 'Приёмка отменена'],
  closed: ['tender.history.action.closed', 'Тендер закрыт'],
};

/** Подписи полей журнала тендера. */
const FIELDS: Record<string, [string, string]> = {
  deadline_at: ['tender.tenders.deadline', 'Срок приёма предложений'],
  currency_code: ['tender.tenders.currency', 'Валюта'],
  delivery_terms: ['tender.tenders.deliveryTerms', 'Условия поставки'],
  quality_reviewer_user_id: ['tender.tenders.reviewer', 'Проверяющий качества'],
  request: ['tender.history.field.request', 'Заявка'],
  invitation: ['tender.history.field.invitation', 'Приглашение'],
  email: ['tender.history.field.email', 'E-mail'],
  name: ['tender.history.field.name', 'Участник'],
};

/** Подписи событий портала (`PortalEventKind`). */
const PORTAL_EVENTS: Record<string, [string, string]> = {
  bound: ['tender.portalEvent.bound', 'Устройство привязано'],
  bind_refused: ['tender.portalEvent.bind_refused', 'Привязка отклонена'],
  offer_saved: ['tender.portalEvent.offer_saved', 'Черновик предложения сохранён'],
  offer_submitted: ['tender.portalEvent.offer_submitted', 'Предложение отправлено'],
  offer_withdrawn: ['tender.portalEvent.offer_withdrawn', 'Предложение отозвано'],
  declined: ['tender.portalEvent.declined', 'Отказ от участия'],
  file_uploaded: ['tender.portalEvent.file_uploaded', 'Файл КП загружен'],
  file_removed: ['tender.portalEvent.file_removed', 'Файл КП удалён'],
  device_reset: ['tender.portalEvent.device_reset', 'Привязка устройства сброшена'],
};

/** Короткая подробность события: имя файла, версия предложения, причина отказа. */
function eventDetail(event: PortalEvent): string {
  const meta = event.meta ?? {};
  const parts = [meta.name, meta.version !== undefined ? `v${String(meta.version)}` : null,
    meta.reason, meta.comment]
    .filter((value) => typeof value === 'string' || typeof value === 'number')
    .map(String);
  return parts.join(' · ');
}

function PortalActivity({ tenderId, invitations }: { tenderId: string; invitations: Invitation[] }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState(invitations[0]?.id ?? '');
  const events = useQuery({
    queryKey: tenderKeys.events(tenderId, picked),
    queryFn: () => tendersApi.events(tenderId, picked),
    enabled: Boolean(picked),
  });

  if (invitations.length === 0) {
    return (
      <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
        {t('tender.history.noParticipants', 'Участников пока нет — активность появится после приглашения.')}
      </p>
    );
  }
  const rows = [...(events.data ?? [])].reverse();
  return (
    <div className="space-y-3">
      <Select value={picked} onValueChange={setPicked}>
        <SelectTrigger className="w-full sm:w-96" aria-label={t('tender.history.participant', 'Участник')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {invitations.map((row) => (
            <SelectItem key={row.id} value={row.id}>{`${row.name} · ${row.email}`}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {events.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : events.isError ? (
        <p className="text-sm text-destructive">
          {t('tender.history.portalFailed', 'Не удалось загрузить активность участника.')}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          {t('tender.history.noPortalEvents', 'Участник ещё не открывал ссылку.')}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-40">{t('tender.history.when', 'Когда')}</TableHead>
                <TableHead>{t('tender.history.event', 'Событие')}</TableHead>
                <TableHead>{t('tender.history.detail', 'Подробности')}</TableHead>
                <TableHead>IP</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const label = PORTAL_EVENTS[row.kind];
                return (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatDateTime(row.created_at)}</TableCell>
                    <TableCell>{label ? t(label[0], label[1]) : row.kind}</TableCell>
                    <TableCell className="text-muted-foreground">{eventDetail(row) || '—'}</TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{row.ip || '—'}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

export function TenderHistoryTab({ tenderId, invitations }: { tenderId: string; invitations: Invitation[] }) {
  const { t } = useTranslation();
  const translate = (dict: Record<string, [string, string]>) =>
    Object.fromEntries(Object.entries(dict).map(([key, [i18n, fallback]]) => [key, t(i18n, fallback)]));
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h3 className="text-lg font-semibold">{t('tender.history.changes', 'Изменения тендера')}</h3>
        <JournalTable
          objectType="tender.tender"
          objectId={tenderId}
          endpoint={tenderHistoryPath(tenderId)}
          actionLabels={translate(ACTIONS)}
          fieldLabels={translate(FIELDS)}
        />
      </section>
      <section className="space-y-2">
        <h3 className="text-lg font-semibold">{t('tender.history.portal', 'Активность поставщика на портале')}</h3>
        <PortalActivity tenderId={tenderId} invitations={invitations} />
      </section>
    </div>
  );
}

export default TenderHistoryTab;
