/**
 * Плашка «Создано из тендера» на карточке документа БЗО (ревью 22.11, H-23;
 * мастер-план тендерного модуля T-07, T-19, T-20).
 *
 * - ЗЗ с `source="tender"` заперта в БЗО (T-07): правка, отправка, отзыв,
 *   отмена и её файлы ведутся из тендерной заявки — плашка объясняет, почему
 *   у карточки «Только просмотр», и ведёт на заявку `ЗТ-…`.
 * - Договор и счёт из тендера (`source_tender`) — обычные документы БЗО со
 *   штатным согласованием (T-19), созданные от имени закупщика (T-20); их
 *   приёмка и сканы закрывающих — в карточке тендера `ТН-…`.
 *
 * БЗО про тендер знает только номер. Ключ для ссылки плашка ищет реестром
 * тендерного модуля (`?q=<номер>`, точное совпадение номера) — там же, где
 * сервер проверяет видимость: нет права или документ чужой — номер остаётся
 * текстом, без ссылки в никуда.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ArrowRight, Gavel } from 'lucide-react';

import api from '@/api/client';
import { apiPath } from '@/api/endpoints';
import { usePermissions } from '@/hooks/usePermissions';

export type TenderOriginKind = 'request' | 'agreement' | 'invoice';

interface Props {
  kind: TenderOriginKind;
  /** `ЗТ-…` у ЗЗ (номер тендерной заявки), `ТН-…` у договора и счёта. */
  number: string;
}

interface Found {
  id: string;
  number: string;
}

/** Реестр отдаёт страницу `{results}` — достаточно её. */
async function findByNumber(registry: 'requests' | 'tenders', number: string): Promise<Found | null> {
  const response = await api.get<{ results?: Found[] }>(apiPath('tender', registry), {
    params: { q: number, page_size: 5 },
  });
  return (response.data?.results ?? []).find((row) => row.number === number) ?? null;
}

export function TenderOriginBanner({ kind, number }: Props) {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const fromRequest = kind === 'request';
  const registry = fromRequest ? 'requests' : 'tenders';
  const node = fromRequest ? 'tender.requests' : 'tender.tenders';
  const canSee = permissions.can(node, 'view');

  const found = useQuery({
    queryKey: ['tender', registry, 'by-number', number],
    queryFn: () => findByNumber(registry, number),
    enabled: canSee && Boolean(number),
    staleTime: 60_000,
    retry: false,
  });
  const href = found.data
    ? `/tender/${registry}/${found.data.id}`
    : null;

  const title = fromRequest
    ? t('bpp.tenderOrigin.requestTitle', 'Заявка создана из тендерной заявки {{number}}', { number })
    : kind === 'agreement'
      ? t('bpp.tenderOrigin.agreementTitle', 'Договор создан из тендера {{number}}', { number })
      : t('bpp.tenderOrigin.invoiceTitle', 'Счёт создан из тендера {{number}}', { number });
  const text = fromRequest
    ? t('bpp.tenderOrigin.requestText',
      'Её ведёт тендерный модуль: правка, отправка, отзыв, отмена и файлы здесь закрыты и делаются в тендерной заявке. Позиции не попадают в План закупок — договор или счёт по ним создаёт тендер после утверждения победителя.')
    : t('bpp.tenderOrigin.documentText',
      'Поставщик, позиции и цены взяты из утверждённого выбора победителя. Согласование и оплата идут здесь по обычным правилам, а приёмку поставки и сканы закрывающих документов закупщик ведёт в карточке тендера.');

  return (
    <div
      role="note"
      data-testid="tender-origin"
      className="flex flex-col gap-3 rounded-lg border border-sky-300 bg-sky-50 p-3 text-sm dark:border-sky-800 dark:bg-sky-950/40 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex gap-2">
        <Gavel className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-0.5">
          <div className="font-medium">{title}</div>
          <div className="text-muted-foreground">{text}</div>
        </div>
      </div>
      {href && (
        <Link
          to={href}
          className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
        >
          {fromRequest
            ? t('bpp.tenderOrigin.openRequest', 'Открыть заявку')
            : t('bpp.tenderOrigin.openTender', 'Открыть тендер')}
          <ArrowRight className="h-4 w-4" />
        </Link>
      )}
    </div>
  );
}

export default TenderOriginBanner;
